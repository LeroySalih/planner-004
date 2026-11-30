import type { z } from "zod";

import { query, withDbClient } from "@/lib/db";
import {
  MarkWorksheetActivityBodySchema,
  ShortTextActivityBodySchema,
  ShortTextSubmissionBodySchema,
  UploadCodeActivityBodySchema,
  UploadCodeSubmissionBodySchema,
  UploadSpreadsheetActivityBodySchema,
  UploadSpreadsheetSubmissionBodySchema,
  UploadWorksheetActivityBodySchema,
  UploadWorksheetSubmissionBodySchema,
} from "@/types";
import { markWithModel, type CriterionContext, type MarkingRequest } from "@/lib/ai/marking";
import { UploadFileMarkingError, buildUploadFileMarkingRequest, uploadFileQueueDecision } from "@/lib/ai/upload-file-marking";
import { resolveModelRoute } from "@/lib/ai/model-routing";
import { applyAiMarkPayload } from "@/lib/ai/apply-ai-mark";
import { applyRevisionMarkPayload } from "@/lib/ai/apply-revision-mark";
import { parseSpreadsheet, type ParsedSheet } from "@/lib/spreadsheet/parse-xlsx";
import { createLocalStorageClient } from "@/lib/storage/local-storage";
import { emitSubmissionEvent } from "@/lib/sse/topics";
import { logQueueEvent } from "@/lib/ai/marking-log";
import { runCacheStaggered } from "@/lib/ai/cache-warm-order";
import {
  hasOpenBatchWork,
  pollOpenBatches,
  releaseOverdueBatchItems,
  submitParkedBatchItems,
  type BatchJobResult,
} from "@/lib/ai/message-batches";
import { joinLabels } from "@/lib/utils";
import { fetchCriterionForMarking } from "@/lib/scoring/success-criteria";
import { isAssessmentPaperType, isPracticalAssessmentType, isQuestionMarkedActivityType } from "@/dino.config";
import { practicalTypeConfig } from "@/lib/practical-assessment/types";
import { insertPupilActivityFeedbackEntry } from "@/lib/feedback/pupil-activity-feedback";

/** Job types the marking worker claims for submissions: an assessment paper's read, and every mark. */
const SUBMISSION_JOB_TYPES = ["ai_mark", "ai_read"];

/** Infer an image MIME type from a filename, for building data URIs. */
function inferImageMime(fileName: string): string {
  const n = fileName.toLowerCase();
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".webp")) return "image/webp";
  if (n.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}


/**
 * Render a parsed workbook as text for the marking model: one block per sheet,
 * tab-separated cells, with formulas shown as `=FORMULA -> result` so guidance
 * written about formulas can actually be checked.
 */
function renderSpreadsheetForMarking(sheets: ParsedSheet[]): string {
  return sheets
    .map((sheet) => {
      const rows = sheet.rows
        .map((row) =>
          row
            .map((cell) => {
              if (!cell) return ""
              if (cell.formula) {
                return `=${cell.formula} -> ${cell.result ?? ""}`
              }
              return cell.value === null || cell.value === undefined ? "" : String(cell.value)
            })
            .join("\t"),
        )
        .join("\n")
      return `--- Sheet: ${sheet.sheetName} ---\n${rows}`
    })
    .join("\n\n")
}

async function resolveUploadWorksheetMarkingGuidance(
  markingGuidance: string,
  markingGuidanceId: string | undefined,
): Promise<string> {
  if (!markingGuidanceId) {
    return markingGuidance;
  }

  const { rows } = await query<{ content: string }>(
    `SELECT content FROM marking_guidances WHERE id = $1`,
    [markingGuidanceId],
  );

  const guidanceContent = rows[0]?.content;
  if (!guidanceContent) {
    return markingGuidance;
  }

  return [guidanceContent, markingGuidance].filter((part) => part.trim().length > 0).join("\n\n");
}

export { logQueueEvent } from "@/lib/ai/marking-log";

/**
 * `questionIds` (practical assessments only, remark_assessment_activity):
 * the read is limited to those questions. Only their open mark jobs are
 * dropped, and the ai_read payload carries them, so the read changes only
 * those questions (completeAssessmentRead).
 */
export async function enqueueMarkingTasks(
  assignmentId: string,
  tasks: Array<{ submissionId: string }>,
  options?: { processAfterSeconds?: number; questionIds?: string[] },
) {
  if (tasks.length === 0) return;

  const delaySecs = options?.processAfterSeconds ?? 0;
  const questionIds = options?.questionIds ?? null;

  await logQueueEvent(
    "info",
    `Enqueueing ${tasks.length} tasks for assignment ${assignmentId}` +
      (delaySecs > 0 ? ` (debounced ${delaySecs}s)` : ""),
  );

  for (const task of tasks) {
    const { rows: typeRows } = await query<{
      type: string | null;
      activity_body: unknown;
      submission_body: unknown;
    }>(
      `select a.type, a.body_data as activity_body, s.body as submission_body
       from submissions s join activities a on a.activity_id = s.activity_id
       where s.submission_id = $1`,
      [task.submissionId],
    );
    if (isPracticalAssessmentType(typeRows[0]?.type)) {
      await enqueuePracticalSubmission(task.submissionId, assignmentId, delaySecs, questionIds);
      continue;
    }
    if (questionIds) {
      throw new Error("Only a practical assessment's read can be limited to some questions.");
    }
    if (isAssessmentPaperType(typeRows[0]?.type)) {
      await enqueueAssessmentPaperSubmission(task.submissionId, assignmentId, delaySecs);
      continue;
    }

    // An upload-file is AI-marked only with its "Mark with AI" switch on;
    // otherwise it stays the teacher's to mark, as it always was.
    const uploadFileDecision = typeRows[0]?.type === "upload-file"
      ? uploadFileQueueDecision(typeRows[0].activity_body, typeRows[0].submission_body)
      : null;
    if (uploadFileDecision && "skip" in uploadFileDecision) {
      await query(
        `update submissions set mark_status=null, mark_error=null where submission_id=$1`,
        [task.submissionId],
      );
      await logQueueEvent(
        "info",
        `Skipped submission ${task.submissionId}: AI marking is off for this upload-file activity`,
      );
      continue;
    }

    // Fan out: one job per success criterion, so each is marked, retried and
    // resolved independently.
    const { rows: criteriaRows } = await query<{ success_criteria_id: string }>(
      `select acs.success_criteria_id
       from submissions s
       join activity_success_criteria acs on acs.activity_id = s.activity_id
       where s.submission_id = $1
       order by acs.success_criteria_id`,
      [task.submissionId],
    );

    const criteriaIds = (criteriaRows ?? []).map((row) => row.success_criteria_id);

    // An activity without criteria is not marked and does not count towards
    // progress (migration 129), so no model call is spent on it. The status
    // is cleared rather than left 'waiting', which nothing would move on.
    if (criteriaIds.length === 0) {
      await query(
        `update submissions set mark_status=null, mark_error=null where submission_id=$1`,
        [task.submissionId],
      );
      await logQueueEvent(
        "info",
        `Skipped submission ${task.submissionId}: its activity has no success criteria, so it is not marked`,
      );
      continue;
    }

    // Only the latest attempt is scored, so an earlier one's queued marking
    // is wasted whether or not this one can be marked.
    if (typeRows[0]?.type === "upload-file") {
      await supersedeEarlierAttempts(task.submissionId);
    }
    // Work the model can read none of (only a .docx, say) is refused here,
    // before any job exists, with the reason where the teacher sees it.
    if (uploadFileDecision && "refuse" in uploadFileDecision) {
      await holdUploadFileSubmission(task.submissionId, uploadFileDecision.refuse);
      continue;
    }

    await query(
      `update submissions set mark_status='waiting', mark_error=null where submission_id=$1`,
      [task.submissionId],
    );

    // Clear any prior per-criterion results so a re-mark starts clean. Teacher
    // overrides survive — they are authoritative and must not be re-marked.
    await query(
      `delete from submission_sc_marks
       where submission_id = $1 and provenance <> 'teacher'`,
      [task.submissionId],
    );

    for (const criterionId of criteriaIds) {
      await enqueueAiMarkJob(task.submissionId, assignmentId, delaySecs, criterionId);
    }

    await logQueueEvent(
      "info",
      `Fanned out ${criteriaIds.length} criterion jobs for submission ${task.submissionId}`,
    );
  }
}

/**
 * Leave an upload-file submission unmarked because the AI cannot read it: any
 * open job is closed and the submission shows `marking-error` with the reason,
 * so the teacher knows to mark it and it is never left in 'marking'.
 */
async function holdUploadFileSubmission(submissionId: string, reason: string) {
  await query(
    `update external_jobs set status='error', last_error=$2, updated_at=now()
     where job_type='ai_mark' and status in ('pending','processing')
       and payload->>'submissionId' = $1`,
    [submissionId, reason],
  );
  const { rows } = await query<{ activity_id: string; user_id: string }>(
    `update submissions set mark_status='marking-error', mark_error=$2 where submission_id=$1
     returning activity_id, user_id`,
    [submissionId, reason],
  );
  await logQueueEvent("info", `Not enqueued: upload-file submission ${submissionId}`, { reason });
  void emitSubmissionEvent("submission.updated", {
    submissionId,
    activityId: rows[0]?.activity_id ?? "",
    pupilId: rows[0]?.user_id ?? "",
    markStatus: "marking-error",
    markError: reason,
  });
}

/**
 * Every upload-file upload is a new attempt carrying all the pupil's files,
 * and only the latest attempt is scored. A pupil uploading three files in a
 * row would otherwise have three markings queued; the earlier, not yet
 * started, are dropped.
 */
async function supersedeEarlierAttempts(submissionId: string) {
  const { rows } = await query<{ submission_id: string }>(
    `select earlier.submission_id
       from submissions s
       join submissions earlier
         on earlier.activity_id = s.activity_id and earlier.user_id = s.user_id
        and earlier.submission_id <> s.submission_id
        and earlier.attempt_number < s.attempt_number
      where s.submission_id = $1`,
    [submissionId],
  );
  const earlier = rows.map((row) => row.submission_id);
  if (earlier.length === 0) return;
  const { rowCount } = await query(
    `update external_jobs set status='error', last_error='Superseded by a later upload', updated_at=now()
     where job_type='ai_mark' and status='pending' and payload->>'submissionId' = any($1::text[])`,
    [earlier],
  );
  // 'marking' too: a sibling already claimed can finish, but the dropped ones
  // never will, so the set never completes and nothing would move it on.
  await query(
    `update submissions set mark_status=null
     where submission_id = any($1::text[]) and mark_status in ('waiting','marking')`,
    [earlier],
  );
  if (rowCount) {
    await logQueueEvent("info", `Dropped ${rowCount} queued jobs superseded by submission ${submissionId}`);
  }
}

/**
 * An assessment paper is sent only when its script passed the front sheet
 * check, and never when it was folded in from the old assessments module.
 * Sending it queues one `ai_read` job for the script; the read, when it
 * completes, queues one `ai_mark` job per question to mark
 * (completeAssessmentRead). Any open job for the submission is replaced.
 */
async function enqueueAssessmentPaperSubmission(submissionId: string, assignmentId: string, delaySecs: number) {
  const { rows } = await query<{ folded: boolean; front_sheet_check: string | null; has_script: boolean }>(
    `select a.body_data ? 'foldedFromAssessmentIds' as folded,
            sc.front_sheet_check,
            sc.script_id is not null as has_script
       from submissions s
       join activities a on a.activity_id = s.activity_id
       left join lateral (
         select script_id, front_sheet_check from assessment_scripts
          where submission_id = s.submission_id
          order by uploaded_at desc, script_id desc
          limit 1
       ) sc on true
      where s.submission_id = $1`,
    [submissionId],
  );
  const row = rows[0];
  if (!row?.has_script) {
    await holdAssessmentSubmission(submissionId, null);
    await logQueueEvent(
      "info",
      `Skipped submission ${submissionId}: no script has been uploaded for this assessment paper`,
    );
    return;
  }

  const reason = row.folded
    ? "Not marked: this paper was folded in from the old assessments module and keeps its marks."
    : row.front_sheet_check !== "passed"
      ? row.front_sheet_check ?? "Not marked: the script's front sheet has not been checked. Upload it again."
      : null;
  if (reason) {
    await holdAssessmentSubmission(submissionId, reason);
    await logQueueEvent("warn", `Not enqueued: assessment paper submission ${submissionId}`, { reason });
    return;
  }

  await queueQuestionMarkedRead(submissionId, assignmentId, delaySecs);
  await logQueueEvent("info", `Queued the read of assessment paper submission ${submissionId}`);
}

/**
 * A practical assessment (PowerPoint or database) is sent when the pupil
 * hands in (submission_status 'submitted'); before that nothing is done. With
 * a required upload slot empty it is held, naming the slots. Otherwise one
 * `ai_read` job reads the files, without a model
 * (src/lib/powerpoint-assessment/reading.ts), and the read queues one
 * `ai_mark` job per question to mark (completeAssessmentRead). Any open job
 * for the submission is replaced.
 */
async function enqueuePracticalSubmission(
  submissionId: string,
  assignmentId: string,
  delaySecs: number,
  questionIds: string[] | null,
) {
  const { rows } = await query<{ submission_status: string | null; type: string | null; body_data: unknown }>(
    `select s.submission_status, a.type, a.body_data
       from submissions s join activities a on a.activity_id = s.activity_id
      where s.submission_id = $1`,
    [submissionId],
  );
  const row = rows[0];
  if (!row) {
    await logQueueEvent("info", `Not enqueued: practical assessment submission ${submissionId} is not handed in`);
    return;
  }
  const config = practicalTypeConfig(row.type);
  if (row.submission_status !== "submitted") {
    await logQueueEvent("info", `Not enqueued: ${config.label} submission ${submissionId} is not handed in`);
    return;
  }

  const body = config.bodySchema.safeParse(row.body_data ?? {});
  if (!body.success) {
    const reason = `Not marked: this ${config.labelLower}'s upload slots are not set up. Set them up in the lesson editor, then send the work again.`;
    await holdAssessmentSubmission(submissionId, reason);
    await logQueueEvent("warn", `Not enqueued: ${config.label} submission ${submissionId}`, { reason });
    return;
  }
  const slots = (body.data as { uploadSlots: Array<{ key: string; label: string; required: boolean }> }).uploadSlots;
  const { rows: files } = await query<{ slot_key: string }>(
    "select slot_key from practical_submission_files where submission_id = $1",
    [submissionId],
  );
  const handedIn = new Set(files.map((file) => file.slot_key));
  const missing = slots.filter((slot) => slot.required && !handedIn.has(slot.key));
  if (missing.length > 0) {
    const reason = `Not marked: no ${joinLabels(missing.map((slot) => slot.label))} handed in.`;
    await holdAssessmentSubmission(submissionId, reason);
    await logQueueEvent("warn", `Not enqueued: ${config.label} submission ${submissionId}`, { reason });
    return;
  }

  await queueQuestionMarkedRead(submissionId, assignmentId, delaySecs, questionIds);
  await logQueueEvent(
    "info",
    `Queued the read of ${config.label} submission ${submissionId}` +
      (questionIds ? ` for ${questionIds.length} question${questionIds.length === 1 ? "" : "s"}` : ""),
  );
}

/**
 * In one transaction under the submission's row lock: drop its open read and
 * mark jobs, queue one `ai_read`, and set it waiting. With `questionIds` only
 * those questions' mark jobs are dropped (the others' still count towards
 * the submission's completion) and the read's payload names them.
 */
async function queueQuestionMarkedRead(
  submissionId: string,
  assignmentId: string,
  delaySecs: number,
  questionIds: string[] | null = null,
) {
  await withDbClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("select 1 from submissions where submission_id = $1 for update", [submissionId]);
      await client.query(
        `delete from external_jobs
          where job_type = any($2::text[]) and status in ('pending','processing')
            and payload->>'submissionId' = $1
            and ($3::text[] is null or job_type = 'ai_read' or payload->>'questionId' = any($3::text[]))`,
        [submissionId, SUBMISSION_JOB_TYPES, questionIds],
      );
      await client.query(
        `insert into external_jobs (job_type, payload, process_after)
         values ('ai_read',
                 jsonb_build_object('submissionId', $1::text, 'assignmentId', $2::text)
                   || case when $4::text[] is null then '{}'::jsonb
                           else jsonb_build_object('questionIds', to_jsonb($4::text[])) end,
                 now() + make_interval(secs => $3))`,
        [submissionId, assignmentId, delaySecs, questionIds],
      );
      await client.query(
        `update submissions set mark_status='waiting', mark_error=null where submission_id=$1`,
        [submissionId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

/**
 * Leave a question-marked submission unsent: any open job is closed and
 * mark_status is null with the reason in mark_error, so the results page says
 * why it is not being marked.
 */
async function holdAssessmentSubmission(submissionId: string, reason: string | null) {
  await query(
    `update external_jobs set status='error', last_error=$2, updated_at=now()
     where job_type in ('ai_mark','ai_read') and status in ('pending','processing')
       and payload->>'submissionId' = $1`,
    [submissionId, reason ?? "No script uploaded"],
  );
  await query(
    `update submissions set mark_status=null, mark_error=$2 where submission_id=$1`,
    [submissionId, reason],
  );
}

/**
 * Insert (or reset) a single `ai_mark` job on the unified external_jobs queue —
 * one active job per submission. Used by enqueueMarkingTasks and the revision
 * flow. The entity's own status (submissions.mark_status / revision_answers.status)
 * gates claiming; this only manages the job row.
 */
export async function enqueueAiMarkJob(
  submissionId: string,
  assignmentId: string,
  delaySecs = 0,
  successCriteriaId: string | null = null,
) {
  // Dedupe on the (submission, criterion) pair, NOT the submission alone —
  // deleting by submission id would wipe the sibling criteria's jobs as each
  // one is enqueued. `is not distinct from` matches the null used by the
  // whole-activity path.
  await query(
    `delete from external_jobs
     where job_type='ai_mark' and status in ('pending','processing')
       and payload->>'submissionId' = $1
       and payload->>'successCriteriaId' is not distinct from $2`,
    [submissionId, successCriteriaId],
  );
  await query(
    `insert into external_jobs (job_type, payload, process_after)
     values ('ai_mark', jsonb_build_object(
       'submissionId', $1::text,
       'assignmentId', $2::text,
       'successCriteriaId', $4::text
     ), now() + make_interval(secs => $3))`,
    [submissionId, assignmentId, delaySecs, successCriteriaId],
  );
}

/** Of these submissions, the ones of a practical assessment (PowerPoint or database). */
async function practicalSubmissionIds(submissionIds: string[]): Promise<Set<string>> {
  if (submissionIds.length === 0) return new Set();
  const { rows } = await query<{ submission_id: string; type: string | null }>(
    `select s.submission_id, a.type
       from submissions s join activities a on a.activity_id = s.activity_id
      where s.submission_id = any($1::text[])`,
    [Array.from(new Set(submissionIds))],
  );
  return new Set(rows.filter((row) => isPracticalAssessmentType(row.type)).map((row) => row.submission_id));
}

export async function processNextQueueItem() {
  const BATCH_SIZE = 5;

  // 1. Claim a batch of submissions by their mark_status
  // We use the global query pool directly so we don't lock a single client for the duration
  // Claim the JOB rows, not the submission rows.
  //
  // Two things were wrong here for fan-out:
  //
  //  1. The predicate required `sub.mark_status = 'waiting'` and set it to
  //     'marking', so the first criterion claimed made every sibling
  //     permanently unclaimable.
  //  2. More subtly, the statement was an UPDATE on `submissions` driven by
  //     picked jobs. Postgres updates a given target row at most once per
  //     statement, so N criterion jobs sharing one submission collapsed to a
  //     SINGLE claim per batch and the rest were silently dropped.
  //
  // The claim now updates external_jobs directly — one row per job, no
  // collapsing — and the submission's coarse status is set in a separate
  // statement below.
  const { rows } = await query<{
    submission_id: string;
    assignment_id: string;
    success_criteria_id: string | null;
    question_id: string | null;
    job_type: string;
    attempts: number;
    job_id: string;
  }>(
    `
    with picked as (
      select j.job_id
      from external_jobs j
      join submissions sub on sub.submission_id = j.payload->>'submissionId'
      where j.job_type = any($2::text[]) and j.status = 'pending'
        and sub.mark_status in ('waiting', 'marking')
        and j.process_after <= now() and j.attempts < j.max_attempts
      order by j.process_after asc
      limit $1
      for update of j skip locked
    )
    update external_jobs j
    set status = 'processing', updated_at = now()
    from picked
    where j.job_id = picked.job_id
    returning j.job_id as job_id,
              (j.payload->>'submissionId') as submission_id,
              (j.payload->>'assignmentId') as assignment_id,
              (j.payload->>'successCriteriaId') as success_criteria_id,
              (j.payload->>'questionId') as question_id,
              j.job_type as job_type,
              j.attempts as attempts
    `,
    [BATCH_SIZE, SUBMISSION_JOB_TYPES],
  );

  if (rows.length > 0) {
    await query(
      `update submissions set mark_status='marking' where submission_id = any($1::text[])`,
      [Array.from(new Set(rows.map((row) => row.submission_id)))],
    );
  }

  // 1b. Claim a batch of revision answers by their own status lifecycle
  // Revisions are not fanned out per criterion — one job per answer, as before.
  const { rows: revClaimed } = await query<{
    submission_id: string;
    assignment_id: string;
    attempts: number;
    job_id: string;
  }>(
    `update revision_answers ra set status='marking'
     from (
       select j.job_id, (j.payload->>'submissionId') as submission_id, (j.payload->>'assignmentId') as assignment_id, j.attempts
       from external_jobs j
       join revision_answers r on r.answer_id = (j.payload->>'submissionId')::uuid
       where j.job_type = 'ai_mark' and j.status = 'pending' and j.payload->>'assignmentId' = 'revision'
         and r.status = 'pending_marking' and j.process_after <= now() and j.attempts < j.max_attempts
       order by j.process_after asc
       limit $1
       for update of j skip locked
     ) picked
     where ra.answer_id = picked.submission_id::uuid
     returning ra.answer_id as submission_id, picked.assignment_id as assignment_id, picked.attempts as attempts, picked.job_id as job_id`,
    [BATCH_SIZE],
  );

  const claimed = [...(rows as any[]), ...(revClaimed as any[])];

  if (claimed.length === 0) {
    await logUnclaimedJobs();
    return { processed: 0, remaining: 0 };
  }
  for (const item of claimed) {
    console.log(
      `[marking-queue] Claimed ${item.job_type ?? "ai_mark"} job ${item.job_id} (submission ${item.submission_id}${item.question_id ? `, question ${item.question_id}` : ""}, attempt ${Number(item.attempts) + 1})`,
    );
  }

  // The submission claim already transitioned its job rows to 'processing'.
  // The revision claim transitions the answer, not the job, so its jobs still
  // need moving so recovery can find them.
  if (revClaimed.length > 0) {
    await query(
      `update external_jobs set status='processing', updated_at=now() where job_id = any($1::uuid[])`,
      [revClaimed.map((item) => item.job_id)],
    );
  }

  await logQueueEvent(
    "info",
    `Claimed batch of ${claimed.length} items for processing`,
  );

  // 2. Process in parallel, except that a practical assessment hand-in's mark
  // jobs are staggered, each starting once the one before has begun its
  // response, so they find the prompt cache warm (cache-warm-order.ts).
  const practicalSubmissions = await practicalSubmissionIds(
    rows.filter((row) => row.job_type === "ai_mark" && row.question_id).map((row) => row.submission_id),
  );
  const results = await runCacheStaggered(
    claimed,
    (item) =>
      item.job_type === "ai_mark" && item.question_id && practicalSubmissions.has(item.submission_id)
        ? item.submission_id
        : null,
    (item) => processSingleItem(item),
  );

  // 3. Check remaining
  const { rows: countRows } = await query(
    `select
       (select count(*) from external_jobs j join submissions s on s.submission_id=j.payload->>'submissionId' where j.job_type in ('ai_mark','ai_read') and j.status='pending' and s.mark_status in ('waiting','marking') and j.process_after<=now() and j.attempts<j.max_attempts)
     + (select count(*) from external_jobs j join revision_answers r on r.answer_id=(j.payload->>'submissionId')::uuid where j.job_type='ai_mark' and j.status='pending' and j.payload->>'assignmentId'='revision' and r.status='pending_marking' and j.process_after<=now() and j.attempts<j.max_attempts)
       as count`,
  );
  const remainingCount = parseInt((countRows[0] as any).count, 10);

  if (remainingCount === 0) {
    await logQueueEvent(
      "info",
      "Queue processing complete (no remaining pending items)",
    );
  }

  // Count successfully processed items (fulfilled promises)
  const processedCount = results.filter((r) => r.status === "fulfilled").length;

  return { processed: processedCount, remaining: remainingCount };
}

/**
 * A failure retrying cannot fix, such as an activity with no task or marking
 * guidance. It fails the submission at once instead of after every retry.
 */
class PermanentMarkingError extends Error {}

function isPermanentMarkingError(error: unknown): boolean {
  return error instanceof PermanentMarkingError ||
    (error instanceof Error && (error as { permanent?: unknown }).permanent === true);
}

function parseActivityBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const missing = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "body")))].join(", ");
  throw new PermanentMarkingError(
    `The activity is not set up for marking (missing or invalid: ${missing}). Complete it in the lesson editor, then resend the work for marking.`,
  );
}

/**
 * Run one claimed job (status 'processing'). Exported for the checks; the
 * worker claims through processNextQueueItem. `options.batch`: the job's
 * Message Batch result (runBatchTick), handled as its reply.
 */
export async function processSingleItem(
  item: {
    submission_id: string;
    assignment_id: string;
    success_criteria_id?: string | null;
    question_id?: string | null;
    job_type?: string;
    attempts: number;
    job_id: string;
  },
  options: { batch?: BatchJobResult } = {},
) {
  const criterionId = item.success_criteria_id ?? null;
  const isAssessmentJob = item.job_type === "ai_read" || Boolean(item.question_id);

  try {
    await logQueueEvent(
      "info",
      `Processing submission ${item.submission_id}` +
        (criterionId ? ` criterion ${criterionId}` : "") +
        ` (Attempt ${item.attempts})`,
    );

    // 2. Fetch context for DO function
    // Use global query for parallel safety
    const { rows: contextRows } = await query(
      `
        SELECT
          s.body as submission_body,
          s.user_id as pupil_id,
          a.body_data as activity_body,
          a.activity_id,
          a.type,
          a.max_marks
        FROM submissions s
        JOIN activities a ON a.activity_id = s.activity_id
        WHERE s.submission_id = $1
        LIMIT 1
        `,
      [item.submission_id],
    );

    let context = contextRows[0];

    // Fallback: Check revision_answers if not found in submissions
    if (!context) {
      const { rows: revisionRows } = await query(
        `
          SELECT
            ra.answer_data as submission_body,
            r.pupil_id as pupil_id,
            a.body_data as activity_body,
            a.activity_id,
            a.type,
            a.max_marks
          FROM revision_answers ra
          JOIN revisions r ON r.revision_id = ra.revision_id
          JOIN activities a ON a.activity_id = ra.activity_id
          WHERE ra.answer_id = $1
          LIMIT 1
          `,
        [item.submission_id], // We queue answer_id as submission_id
      );
      context = revisionRows[0];
    }
    if (!context) {
      throw new Error("Submission or activity context missing");
    }

    if (isQuestionMarkedActivityType(context.type as string)) {
      await processQuestionMarkedItem(item, {
        activityId: context.activity_id as string,
        pupilId: context.pupil_id as string,
        type: context.type as string,
      }, options.batch);
      return;
    }

    const SUPPORTED_TYPES = new Set(["short-text-question", "upload-spreadsheet", "upload-code", "upload-worksheet", "mark-worksheet", "upload-file"]);
    if (!SUPPORTED_TYPES.has(context.type as string)) {
      await logQueueEvent(
        "warn",
        `Skipping unsupported activity type ${context.activity_id}`,
        { type: context.type },
      );

      // Unsupported: mark the submission as errored and error the job so we don't retry
      await query(
        `update submissions set mark_status='marking-error', mark_error='Unsupported activity type' where submission_id=$1`,
        [item.submission_id],
      );
      await query(
        `update external_jobs set status='error', last_error='Unsupported activity type', updated_at=now() where job_id=$1`,
        [item.job_id],
      );
      void emitSubmissionEvent("submission.updated", {
        submissionId: item.submission_id,
        activityId: context.activity_id as string,
        pupilId: context.pupil_id as string,
        markStatus: "marking-error",
        markError: "Unsupported activity type",
      });
      return;
    }

    // Emit marking SSE now that we know this item will be sent to the AI
    void emitSubmissionEvent("submission.updated", {
      submissionId: item.submission_id,
      activityId: context.activity_id as string,
      pupilId: context.pupil_id as string,
      markStatus: "marking",
    });


    // When this job targets a single criterion, the model assesses that
    // criterion alone and max_marks becomes the criterion's ceiling — not the
    // activity's.
    const criterion = criterionId
      ? await fetchCriterionForMarking(criterionId)
      : null;

    if (criterionId && !criterion) {
      throw new Error(`Success criterion ${criterionId} not found`);
    }

    const criterionContext: CriterionContext | null = criterion
      ? {
        successCriteriaId: criterion.successCriteriaId,
        scType: criterion.scType,
        description: criterion.description,
        descriptors: criterion.descriptors,
      }
      : null;

    const effectiveMaxMarks = criterion
      ? criterion.available
      : (typeof context.max_marks === "number" ? context.max_marks : 1);

    let markingRequest: MarkingRequest;

    if (context.type === "short-text-question") {
      const parsedActivity = parseActivityBody(ShortTextActivityBodySchema, context.activity_body);
      const parsedSubmission = ShortTextSubmissionBodySchema.parse(
        context.submission_body,
      );

      markingRequest = {
        question: parsedActivity.question,
        modelAnswer: parsedActivity.modelAnswer ?? null,
        markingGuidance:
          (parsedActivity as { markingGuidance?: string }).markingGuidance ?? null,
        pupilAnswer: parsedSubmission.answer || "",
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
      };
    } else if (context.type === "upload-spreadsheet") {
      const parsedActivity = parseActivityBody(UploadSpreadsheetActivityBodySchema, context.activity_body);
      const parsedSubmission = UploadSpreadsheetSubmissionBodySchema.parse(
        context.submission_body,
      );

      const storage = createLocalStorageClient("lessons");
      const { stream, error: streamError } = await storage.getFileStream(
        parsedSubmission.filePath,
      );
      if (streamError || !stream) {
        throw new Error(
          `Failed to read spreadsheet file at ${parsedSubmission.filePath}: ${streamError?.message ?? "no stream"}`,
        );
      }

      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const spreadsheetData = await parseSpreadsheet(Buffer.concat(chunks));

      // The model reads the parsed cell grid rather than the raw file: it
      // carries the formulas and computed values, which is what the guidance
      // is written against.
      markingRequest = {
        question: parsedActivity.task,
        modelAnswer: null,
        markingGuidance: parsedActivity.markingGuidance,
        pupilAnswer: renderSpreadsheetForMarking(spreadsheetData),
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
      };
    } else if (context.type === "upload-code") {
      const parsedActivity = parseActivityBody(UploadCodeActivityBodySchema, context.activity_body);
      const parsedSubmission = UploadCodeSubmissionBodySchema.parse(
        context.submission_body ?? {},
      );

      // The source goes through `code` rather than `pupilAnswer` so
      // markWithModel applies the no-solutions instruction and strips any
      // handed-back answer from the feedback.
      markingRequest = {
        question: parsedActivity.task,
        modelAnswer: null,
        markingGuidance: parsedActivity.markingGuidance,
        pupilAnswer: "",
        code: {
          source: parsedSubmission.code ?? "",
          language: parsedActivity.language || "python",
        },
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
      };
    } else if (context.type === "upload-file") {
      // The pupil's current files go to the model as images, PDFs or text,
      // and any it cannot read are left out and named in the prompt. Work
      // with no readable file was refused at enqueue, and is refused again
      // here (as a permanent error) in case the files changed since.
      const storage = createLocalStorageClient("lessons");
      markingRequest = await buildUploadFileMarkingRequest({
        activityBody: context.activity_body,
        submissionBody: context.submission_body,
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
        readFile: async (path) => {
          const { stream, error: streamError } = await storage.getFileStream(path);
          if (streamError || !stream) {
            throw new Error(`Failed to read uploaded file at ${path}: ${streamError?.message ?? "no stream"}`);
          }
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return Buffer.concat(chunks);
        },
      });
    } else if (context.type === "mark-worksheet") {
      // Mark Worksheet: no OCR step. The pupil's images go to the vision model
      // alongside the teacher's blank worksheet and answer sheet.
      const parsedActivity = parseActivityBody(MarkWorksheetActivityBodySchema, context.activity_body);
      const parsedSubmission = UploadWorksheetSubmissionBodySchema.parse(
        context.submission_body ?? {},
      );

      const storage = createLocalStorageClient("lessons");
      const toImages = async (
        list: Array<{ filePath: string; fileName: string }>,
      ): Promise<Array<{ dataUrl: string; fileName: string }>> => {
        const out: Array<{ dataUrl: string; fileName: string }> = [];
        for (const img of list) {
          const { stream, error: streamError } = await storage.getFileStream(img.filePath);
          if (streamError || !stream) {
            throw new Error(
              `Failed to read image at ${img.filePath}: ${streamError?.message ?? "no stream"}`,
            );
          }
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const base64 = Buffer.concat(chunks).toString("base64");
          out.push({ dataUrl: `data:${inferImageMime(img.fileName)};base64,${base64}`, fileName: img.fileName });
        }
        return out;
      };

      const [pupilImages, answerImages, worksheetImages] = await Promise.all([
        toImages(parsedSubmission.images),
        toImages(parsedActivity.answerImages),
        toImages(parsedActivity.worksheetImages),
      ]);

      const resolvedMarkingGuidance = await resolveUploadWorksheetMarkingGuidance(
        parsedActivity.markingGuidance,
        parsedActivity.markingGuidanceId,
      );

      markingRequest = {
        question:
          "Mark the pupil's completed worksheet. The images are, in order: the blank worksheet, the answer sheet, then the pupil's work.",
        modelAnswer: null,
        markingGuidance: resolvedMarkingGuidance,
        pupilAnswer: "",
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
        images: [...worksheetImages, ...answerImages, ...pupilImages],
      };
    } else {
      const parsedActivity = parseActivityBody(UploadWorksheetActivityBodySchema, context.activity_body);
      const parsedSubmissionBody = UploadWorksheetSubmissionBodySchema.parse(
        context.submission_body ?? {},
      );

      const resolvedMarkingGuidance = await resolveUploadWorksheetMarkingGuidance(
        parsedActivity.markingGuidance,
        parsedActivity.markingGuidanceId,
      );

      // Upload Exam Question marks the OCR'd text, so it uses the same
      // contract as short-text: task as the question, no model answer.
      markingRequest = {
        question: parsedActivity.task,
        modelAnswer: null,
        markingGuidance: resolvedMarkingGuidance,
        pupilAnswer: parsedSubmissionBody.extractedText ?? "",
        maxMarks: effectiveMaxMarks,
        criterion: criterionContext,
      };
    }

    // Resolved once, after the per-type branches above, so adding an activity
    // type does not mean remembering to route it. The admin screen keys routes
    // on (activity type, criterion type); a criterion-less job asks for the
    // activity-wide row by passing null.
    const route = await resolveModelRoute(
      context.type as string,
      criterionContext?.scType ?? null,
    );
    markingRequest.provider = route.provider;
    markingRequest.model = route.model;

    await logQueueEvent("info", `Marking submission ${item.submission_id}`, {
      type: context.type,
      successCriteriaId: criterionId,
      maxMarks: effectiveMaxMarks,
      imageCount: markingRequest.images?.length ?? 0,
      provider: route.provider,
      model: route.model,
    });

    const marked = await markWithModel(markingRequest);

    await logQueueEvent("info", `Marked submission ${item.submission_id}`, {
      successCriteriaId: criterionId,
      marksAwarded: marked.marksAwarded,
      maxMarks: effectiveMaxMarks,
      durationMs: marked.call.durationMs,
      attempts: marked.call.attempts,
    });

    // Keep the call on the job row so a marking run can be reviewed later:
    // what was asked, what came back, how long it took.
    await query(
      `update external_jobs
       set model_request = $2::jsonb,
           model_response = $3::jsonb,
           duration_ms = $4,
           updated_at = now()
       where job_id = $1`,
      [
        item.job_id,
        JSON.stringify(marked.call.request),
        JSON.stringify(marked.call.response),
        marked.call.durationMs,
      ],
    );

    // Apply in the same pass. The payload shapes are unchanged from the webhook
    // contract they replace, so the apply layer is untouched.
    // The apply layer reports permanent problems (undecodable assignment id,
    // missing activity, unsupported type) as ok:false rather than throwing.
    // Ignoring that would resolve the job and strand the submission in
    // 'marking' forever, so treat it as a failure of this job.
    if (item.assignment_id === "revision") {
      const applied = await applyRevisionMarkPayload({
        group_assignment_id: "revision",
        activity_id: context.activity_id as string,
        results: [{
          pupil_id: context.pupil_id as string,
          score: effectiveMaxMarks > 0 ? marked.marksAwarded / effectiveMaxMarks : 0,
          feedback: marked.feedback,
        }],
      });
      if (!applied.ok) {
        throw new Error(`Revision mark not applied: ${applied.reason ?? "unknown"}`);
      }
    } else {
      const applied = await applyAiMarkPayload({
        group_assignment_id: item.assignment_id,
        activity_id: context.activity_id as string,
        results: [{
          pupil_id: context.pupil_id as string,
          marks_awarded: marked.marksAwarded,
          max_marks: effectiveMaxMarks,
          feedback: marked.feedback,
          submission_id: item.submission_id,
          ...(criterionId ? { success_criteria_id: criterionId } : {}),
        }],
      });
      if (!applied.ok) {
        throw new Error(`Mark not applied: ${applied.reason ?? "unknown"}`);
      }
      if (applied.summary && applied.summary.updated === 0 && applied.summary.created === 0) {
        throw new Error(
          `Mark produced no change (skipped ${applied.summary.skipped}, errors ${applied.summary.errors})`,
        );
      }
    }

    // The worker owns the job lifecycle now that there is no callback.
    await resolveQueueItem(item.submission_id, criterionId);

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(
      `[marking-queue] Failed to process submission ${item.submission_id}:`,
      error,
    );
    await logQueueEvent("error", `Failed to process submission ${item.submission_id}`, {
      error: errorMessage,
    });

    const { rows: bumped } = await query<{ attempts: number; max_attempts: number }>(
      `update external_jobs
         set attempts = attempts + 1,
             last_error = $1,
             updated_at = now()
       where job_id = $2
       returning attempts, max_attempts`,
      [errorMessage, item.job_id],
    );
    if (bumped.length === 0) {
      // The job has gone: the work was sent again while it ran (a new
      // hand-in or upload replaces the open jobs). The submission and its
      // other jobs are the newer run's, so nothing here is touched.
      await logQueueEvent("info", `Superseded job ${item.job_id} failed after it was replaced; ignored`, {
        submissionId: item.submission_id,
        error: errorMessage,
      });
      return;
    }
    const attemptsNow = bumped[0]?.attempts ?? 3;
    const maxAttempts = bumped[0]?.max_attempts ?? 3;
    const isRevision = item.assignment_id === "revision";
    if (isPermanentMarkingError(error) || attemptsNow >= maxAttempts) {
      // Final failure: leave the job as 'error' (retained for observability).
      await query(
        `update external_jobs set status='error', process_after=now() where job_id=$1`,
        [item.job_id],
      );
      if (isRevision) {
        await query(
          `update revision_answers set status='pending_manual' where answer_id=$1`,
          [item.submission_id],
        );
      } else {
        // An upload-file refusal is written for the teacher and is the same
        // for every criterion, so it is shown as it is.
        const failureNote = error instanceof UploadFileMarkingError
          ? errorMessage
          : item.job_type === "ai_read"
          ? `${await readFailurePrefix(item.submission_id)}: ${errorMessage}`
          : item.question_id
            ? `${await questionLabel(item.question_id)}: ${errorMessage}`
            : criterionId
              ? `Criterion ${criterionId}: ${errorMessage}`
              : errorMessage;
        await query(
          `update submissions set mark_status='marking-error', mark_error=$1 where submission_id=$2`,
          [failureNote, item.submission_id],
        );
        // Q5: a submission fails as a whole. Close the sibling criterion jobs
        // so they do not sit pending forever behind a submission that will
        // never aggregate. Their completed results stay in submission_sc_marks,
        // so a retrigger only re-runs what actually failed.
        if (criterionId || isAssessmentJob) {
          await abandonSiblingCriterionJobs(
            item.submission_id,
            criterionId
              ? `Abandoned: criterion ${criterionId} failed permanently`
              : `Abandoned: ${failureNote}`,
          );
        }
        const { rows: idRows } = await query<{ activity_id: string; user_id: string }>(
          `select activity_id, user_id from submissions where submission_id=$1`,
          [item.submission_id],
        );
        void emitSubmissionEvent("submission.updated", {
          submissionId: item.submission_id,
          activityId: idRows[0]?.activity_id ?? "",
          pupilId: idRows[0]?.user_id ?? "",
          markStatus: "marking-error",
          markError: failureNote,
        });
      }
    } else {
      // Transient failure: return the job to the pending pool with backoff so it
      // is re-claimed after the entity status is reset below.
      await query(
        `update external_jobs set status='pending', process_after=now() + interval '30 seconds' where job_id=$1`,
        [item.job_id],
      );
      if (isRevision) {
        await query(
          `update revision_answers set status='pending_marking' where answer_id=$1`,
          [item.submission_id],
        );
      } else {
        await query(
          `update submissions set mark_status='waiting' where submission_id=$1`,
          [item.submission_id],
        );
      }
    }
    // Re-throw to signal failure to Promise.allSettled (optional, but good for counting stats)
    throw error;
  }
}

/** What a failed read was reading, for its failure note. */
async function readFailurePrefix(submissionId: string): Promise<string> {
  const { rows } = await query<{ type: string | null }>(
    "select a.type from submissions s join activities a on a.activity_id = s.activity_id where s.submission_id = $1",
    [submissionId],
  );
  return isPracticalAssessmentType(rows[0]?.type) ? "Reading the files" : "Reading the script";
}

/** "Question 3", for a failure note; the id when the question has gone. */
async function questionLabel(questionId: string): Promise<string> {
  const { rows } = await query<{ label: string }>(
    "select label from activity_questions where question_id::text = $1",
    [questionId],
  );
  return rows[0] ? `Question ${rows[0].label}` : `Question ${questionId}`;
}

/**
 * Run one job of a question-marked activity: the read (`ai_read`) or one
 * question's mark (`ai_mark` with a questionId). An assessment paper's read
 * is of its script (src/lib/assessment-paper/jobs.ts); a practical
 * assessment's (PowerPoint or database) is of the pupil's files, with no model
 * (src/lib/powerpoint-assessment/jobs.ts). The store closes the job in the
 * same transaction as its result (see completeAssessmentRead), so
 * resolveQueueItem is not called. Errors propagate to processSingleItem's
 * retry and failure handling.
 */
async function processQuestionMarkedItem(
  item: { submission_id: string; assignment_id: string; question_id?: string | null; job_type?: string; job_id: string },
  context: { activityId: string; pupilId: string; type: string },
  batch?: BatchJobResult,
) {
  // Loaded on demand: the jobs pull in the file stores and readers (sharp,
  // poppler, the Office readers), which every other importer of this queue
  // can do without.
  const practical = isPracticalAssessmentType(context.type) ? practicalTypeConfig(context.type) : null;
  // A batch result is only ever for an assessment paper's read or a mark
  // (message-batches.ts); a practical read has no model call.
  const options = batch ? { batch } : {};
  type Job = { jobId: string; submissionId: string; assignmentId: string };
  const { runMarkJob, runReadJob } = practical
    ? await import("@/lib/powerpoint-assessment/jobs").then((m) => ({
      runReadJob: (job: Job) => m.runPowerPointReadJob(job),
      runMarkJob: (job: Job & { questionId: string }) => m.runPowerPointMarkJob(job, undefined, options),
    }))
    : await import("@/lib/assessment-paper/jobs").then((m) => ({
      runReadJob: (job: Job) => m.runAssessmentReadJob(job, undefined, options),
      runMarkJob: (job: Job & { questionId: string }) => m.runAssessmentMarkJob(job, undefined, options),
    }));

  void emitSubmissionEvent("submission.updated", {
    submissionId: item.submission_id,
    activityId: context.activityId,
    pupilId: context.pupilId,
    markStatus: "marking",
  });

  const job = { jobId: item.job_id, submissionId: item.submission_id, assignmentId: item.assignment_id };
  let outcome: { totals: { awarded: number; available: number; score: number } | null; complete: boolean };
  if (item.job_type === "ai_read") {
    if (batch && practical) throw new PermanentMarkingError("A practical assessment's read is not sent by batch.");
    outcome = await runReadJob(job);
  } else if (item.question_id) {
    outcome = await runMarkJob({ ...job, questionId: item.question_id });
  } else {
    throw new PermanentMarkingError(
      practical
        ? `A ${practical.labelLower} is read, then marked per question; this job names no question. Send the work again.`
        : "An assessment paper is read, then marked per question; this job names no question. Send the work again.",
    );
  }

  if (outcome.complete) {
    void emitSubmissionEvent("submission.updated", {
      submissionId: item.submission_id,
      activityId: context.activityId,
      pupilId: context.pupilId,
      markStatus: "marked",
      markedAt: new Date().toISOString(),
    });
    await insertPupilActivityFeedbackEntry({
      activityId: context.activityId,
      pupilId: context.pupilId,
      submissionId: item.submission_id,
      source: "ai",
      score: outcome.totals?.score ?? null,
      feedbackText: null,
      createdBy: null,
    });
    await logQueueEvent("info", `${practical ? practical.label : "Assessment paper"} submission ${item.submission_id} fully marked`, {
      awarded: outcome.totals?.awarded ?? null,
      available: outcome.totals?.available ?? null,
    });
  }
}

/**
 * Resolve a finished job. When a criterion id is supplied only that criterion's
 * job is closed — resolving by submission alone would close sibling criteria
 * that are still in flight.
 */
export async function resolveQueueItem(
  submissionId: string,
  successCriteriaId: string | null = null,
) {
  if (successCriteriaId === null) {
    await query(
      `update external_jobs set status='done', updated_at=now()
       where job_type='ai_mark' and payload->>'submissionId'=$1
         and payload->>'successCriteriaId' is null`,
      [submissionId],
    );
    return;
  }

  await query(
    `update external_jobs set status='done', updated_at=now()
     where job_type='ai_mark' and payload->>'submissionId'=$1
       and payload->>'successCriteriaId'=$2`,
    [submissionId, successCriteriaId],
  );
}

/**
 * Close every outstanding criterion (or assessment paper read or question)
 * job for a submission. Used when one fails permanently: the submission is
 * failed as a whole (no partial scores), so the siblings have nothing left to
 * contribute. Marks already recorded stay.
 */
export async function abandonSiblingCriterionJobs(
  submissionId: string,
  reason: string,
) {
  await query(
    `update external_jobs
     set status='error', last_error=$2, updated_at=now()
     where job_type = any($3::text[]) and status in ('pending','processing')
       and payload->>'submissionId'=$1`,
    [submissionId, reason, SUBMISSION_JOB_TYPES],
  );
}

export async function triggerQueueProcessor(baseUrl?: string) {
  const secret = process.env.MARKING_QUEUE_SECRET;
  if (!secret) {
    console.error("[marking-queue] MARKING_QUEUE_SECRET not configured");
    return;
  }

  // Use provided baseUrl or fallback to env var
  let effectiveBaseUrl = baseUrl;
  if (!effectiveBaseUrl && process.env.AI_MARKING_CALLBACK_URL) {
    effectiveBaseUrl = process.env.AI_MARKING_CALLBACK_URL.replace(/\/$/, "");
  }

  if (!effectiveBaseUrl) {
    console.error("[marking-queue] No base URL available to trigger processor");
    return;
  }

  // Note: triggerQueueProcessor calls our INTERNAL API route, not the webhook.
  // The internal API route is likely /api/marking/process-queue (found in file list earlier)
  const url = `${effectiveBaseUrl}/api/marking/process-queue`;
  console.log(`[marking-queue] Triggering processor at: ${url}`);

  // Fire and forget, but say what came back: a refused or failed call (401,
  // a proxy's 403 or 502) used to vanish without a trace.
  void fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${secret}`,
    },
  })
    .then((response) => logTriggerResponse("trigger", response))
    .catch((err) => console.error("[marking-queue] Trigger failed:", err));
}

/** One log line for a call to the queue processor: its status, and the start of the body when it failed. */
export async function logTriggerResponse(kind: "trigger" | "self-chain", response: Response): Promise<void> {
  if (response.ok) {
    console.log(`[marking-queue] Processor ${kind} answered ${response.status}`);
    return;
  }
  const body = await response.text().catch(() => "");
  console.error(`[marking-queue] Processor ${kind} answered ${response.status}: ${body.replace(/\s+/g, " ").slice(0, 200)}`);
}

// The longest a wake for a delayed job is set ahead; a job due later is
// picked up by the wake set when that one fires, or by any trigger before it.
const MAX_WAKE_DELAY_MS = 15 * 60 * 1000
const WAKE = Symbol.for("dino.markingQueueWake")

/**
 * When the queue has nothing due but jobs wait for a later process_after
 * (a teacher's file change, a debounced save), trigger the processor once the
 * earliest is due. Every trigger otherwise comes from new work, so a job that
 * was not due when the last one ran waited for an unrelated save. One timer
 * per server process; an earlier wake replaces a later one.
 */
export async function scheduleWakeForDelayedJobs(): Promise<void> {
  const { rows } = await query<{ due: Date | null }>(
    `select min(due) as due from (
       select j.process_after as due from external_jobs j
         join submissions s on s.submission_id = j.payload->>'submissionId'
        where j.job_type = any($1::text[]) and j.status = 'pending' and j.process_after > now()
          and j.attempts < j.max_attempts and s.mark_status in ('waiting', 'marking')
       union all
       select j.process_after from external_jobs j
         join revision_answers r on r.answer_id = (j.payload->>'submissionId')::uuid
        where j.job_type = 'ai_mark' and j.status = 'pending' and j.payload->>'assignmentId' = 'revision'
          and r.status = 'pending_marking' and j.process_after > now() and j.attempts < j.max_attempts
     ) delayed`,
    [SUBMISSION_JOB_TYPES],
  )
  const due = rows[0]?.due
  if (!due) return
  const at = Math.min(new Date(due).getTime() + 1000, Date.now() + MAX_WAKE_DELAY_MS)
  const holder = globalThis as unknown as Record<symbol, { at: number; timer: ReturnType<typeof setTimeout> } | undefined>
  const current = holder[WAKE]
  if (current && current.at <= at) return
  if (current) clearTimeout(current.timer)
  const timer = setTimeout(() => {
    holder[WAKE] = undefined
    void triggerQueueProcessor()
  }, Math.max(0, at - Date.now()))
  timer.unref?.()
  holder[WAKE] = { at, timer }
  console.log(`[marking-queue] Wake set for ${new Date(at).toISOString()}: a delayed job is due then`)
}

// Nothing was claimed: say why any open job was not, so a stalled queue is
// visible in the container log (one line, only when there are open jobs).
async function logUnclaimedJobs(): Promise<void> {
  const { rows } = await query<{ reason: string; jobs: string }>(
    `select case
              when s.submission_id is null then 'no submission'
              when j.status = 'processing' and exists (select 1 from model_batch_items b where b.job_id = j.job_id) then 'parked for a batch'
              when j.status = 'processing' then 'processing'
              when j.attempts >= j.max_attempts then 'no attempts left'
              when j.process_after > now() then 'waiting until ' || to_char(j.process_after at time zone 'UTC', 'HH24:MI:SS') || ' UTC'
              when s.mark_status is null or s.mark_status not in ('waiting', 'marking') then 'submission mark_status ' || coalesce(s.mark_status, 'null')
              else 'claimable'
            end as reason,
            count(*)::text as jobs
       from external_jobs j
       left join submissions s on s.submission_id = j.payload->>'submissionId'
      where j.job_type = any($1::text[]) and j.status in ('pending', 'processing')
        and coalesce(j.payload->>'assignmentId', '') <> 'revision'
      group by 1`,
    [SUBMISSION_JOB_TYPES],
  );
  if (rows.length === 0) return;
  console.log(`[marking-queue] Nothing claimed; open jobs: ${rows.map((row) => `${row.jobs} ${row.reason}`).join(", ")}`);
}

export async function pruneCompletedQueueItems() {
  // Finished ai_mark jobs are NOT deleted on completion any more — they carry
  // the model request, response and duration, which is the point of recording
  // them. They age out with everything else on the generic 7-day sweep
  // (pruneDoneJobs in lib/jobs/external-jobs.ts).
  //
  // Rows from before that change have no call details and no longer serve a
  // purpose, so clear those out.
  await query(
    `delete from external_jobs
     where job_type='ai_mark' and status='done' and model_request is null`,
  );
}

/**
 * Return jobs stuck in 'processing' (the worker died mid-run) to the queue.
 * A job parked for a Message Batch (a model_batch_items row) is 'processing'
 * for up to a day and is not stuck: it is skipped, and so is its submission
 * while it is parked.
 */
export async function recoverStuckItems() {
  // Only reset a submission to 'waiting' once NO criterion job for it is still
  // progressing. With fan-out, one stalled criterion must not drag a submission
  // whose siblings are mid-flight back to 'waiting'.
  await query(
    `update submissions set mark_status='waiting'
     where mark_status='marking'
       and submission_id in (
         select j.payload->>'submissionId' from external_jobs j
         where j.job_type in ('ai_mark','ai_read') and j.status='processing' and j.updated_at < now() - interval '10 minutes'
           and not exists (select 1 from model_batch_items b where b.job_id = j.job_id)
       )
       and submission_id not in (
         select j.payload->>'submissionId' from external_jobs j
         where j.job_type in ('ai_mark','ai_read')
           and (
             j.status='pending'
             or (j.status='processing' and j.updated_at >= now() - interval '10 minutes')
             or (j.status='processing' and exists (select 1 from model_batch_items b where b.job_id = j.job_id))
           )
       )`,
  );
  await query(
    `update revision_answers set status='pending_marking'
     where status='marking'
       and answer_id in (
         select (payload->>'submissionId')::uuid from external_jobs
         where job_type='ai_mark' and status='processing' and updated_at < now() - interval '10 minutes'
       )`,
  );
  await query(
    `update external_jobs j set status='pending', updated_at=now()
     where j.job_type in ('ai_mark','ai_read') and j.status='processing' and j.updated_at < now() - interval '10 minutes'
       and not exists (select 1 from model_batch_items b where b.job_id = j.job_id)`,
  );
}

/**
 * One tick of Message Batches (message-batches.ts): parked items overdue go
 * back to the direct path, every parked item is submitted (as many batches
 * as the API's request and byte limits need), and due open batches are polled; each
 * ended batch's results are handled as the jobs' replies, through
 * processSingleItem, so a reply is checked, applied, retried or failed
 * exactly as a direct one. Run by the batch driver (batch-driver.ts).
 * Returns what it did; `wake` is true when jobs may now be waiting for the
 * normal queue (a released job, or marks queued by a finished read).
 */
export async function runBatchTick(): Promise<{ submitted: number; handled: number; released: number; dropped: number; wake: boolean }> {
  const result = { submitted: 0, handled: 0, released: 0, dropped: 0, wake: false };
  if (!(await hasOpenBatchWork())) return result;

  result.released += await releaseOverdueBatchItems();
  // Poll first: results that came back are applied even when a slow upload follows.
  const polled = await pollOpenBatches(async (job, batch) => {
    try {
      await processSingleItem(job, { batch });
    } catch {
      // processSingleItem has already put the job back for a (direct) retry, or failed it.
    }
  });
  result.handled += polled.handled;
  result.released += polled.released;
  result.dropped += polled.dropped;
  for (;;) {
    const { submitted } = await submitParkedBatchItems();
    result.submitted += submitted;
    if (submitted === 0) break;
  }
  result.wake = result.handled + result.released > 0;
  return result;
}
