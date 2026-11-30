"use server";

import { query } from "@/lib/db";
import { revalidatePath } from "next/cache";
import {
  logQueueEvent,
  processNextQueueItem,
  triggerQueueProcessor,
  scheduleWakeForDelayedJobs,
} from "@/lib/ai/marking-queue";

export async function readAiMarkingQueueAction() {
  try {
    const { rows } = await query(
      `
      SELECT
        q.job_id as queue_id,
        q.payload->>'submissionId' as submission_id,
        q.payload->>'assignmentId' as assignment_id,
        q.status,
        q.attempts,
        q.last_error,
        q.process_after,
        q.created_at,
        q.updated_at,
        COALESCE(p.first_name, rp.first_name) as first_name,
        COALESCE(p.last_name, rp.last_name) as last_name,
        u.title as unit_title,
        l.title as lesson_title,
        -- An untitled activity is named by its place in the lesson, counted as
        -- the lesson editor lists them (active only, order_by then title).
        CASE
          WHEN NULLIF(btrim(act.title), '') IS NOT NULL THEN act.title
          WHEN act_pos.pos IS NOT NULL THEN 'Activity ' || act_pos.pos
        END as activity_label,
        CASE WHEN q.payload->>'assignmentId' = 'revision' THEN 'Revision' ELSE 'Lesson' END as source_type,
        s.mark_status,
        s.mark_error
      FROM external_jobs q
      -- Regular submissions
      LEFT JOIN submissions s ON s.submission_id = q.payload->>'submissionId' AND q.payload->>'assignmentId' != 'revision'
      LEFT JOIN profiles p ON p.user_id = s.user_id
      LEFT JOIN activities a ON a.activity_id = s.activity_id

      -- Revision answers
      LEFT JOIN revision_answers ra ON ra.answer_id::text = q.payload->>'submissionId' AND q.payload->>'assignmentId' = 'revision'
      LEFT JOIN revisions r ON r.revision_id = ra.revision_id
      LEFT JOIN profiles rp ON rp.user_id = r.pupil_id
      LEFT JOIN activities ra_act ON ra_act.activity_id = ra.activity_id

      -- Whichever of the two the job reached, then its lesson and unit
      LEFT JOIN activities act ON act.activity_id = COALESCE(a.activity_id, ra_act.activity_id)
      LEFT JOIN lessons l ON l.lesson_id = act.lesson_id
      LEFT JOIN units u ON u.unit_id = l.unit_id
      LEFT JOIN LATERAL (
        SELECT ranked.pos
        FROM (
          SELECT sib.activity_id,
                 row_number() OVER (
                   ORDER BY sib.order_by ASC NULLS LAST, COALESCE(sib.title, '') ASC, sib.activity_id
                 ) as pos
          FROM activities sib
          WHERE sib.lesson_id = act.lesson_id AND sib.active = true
        ) ranked
        WHERE ranked.activity_id = act.activity_id
      ) act_pos ON NULLIF(btrim(act.title), '') IS NULL

      WHERE q.job_type IN ('ai_mark', 'ai_read')
      -- Unfinished jobs first, so the rows the counters describe are always on
      -- the page; finished ones follow, newest first.
      ORDER BY
        CASE q.status WHEN 'processing' THEN 0 WHEN 'pending' THEN 1 WHEN 'error' THEN 2 ELSE 3 END,
        q.created_at DESC
      LIMIT 100
      `,
    );

    // Counted from the job rows, the same rows the list shows. Counting
    // submissions by mark_status instead also caught earlier attempts left at
    // 'marking' after a resubmit, whose jobs had long finished, so the header
    // reported work the list never showed.
    const statsResult = await query(
      `
      SELECT
        count(*) filter (where status = 'pending') as waiting,
        count(*) filter (where status = 'processing') as marking,
        count(*) as total
      FROM external_jobs
      WHERE job_type IN ('ai_mark', 'ai_read')
      `,
    );

    return {
      success: true,
      data: rows,
      stats: statsResult.rows[0],
    };
  } catch (error) {
    console.error("[ai-queue] Failed to read queue:", error);
    return { success: false, error: "Failed to load queue data." };
  }
}

export async function retryQueueItemAction(queueId: string) {
  try {
    await query(
      `UPDATE external_jobs SET status = 'pending', attempts = 0, process_after = now(), updated_at = now() WHERE job_id = $1`,
      [queueId],
    );
    // Reset linked submission back to waiting state
    await query(
      `UPDATE submissions SET mark_status = 'waiting'
       WHERE submission_id = (SELECT payload->>'submissionId' FROM external_jobs WHERE job_id = $1)`,
      [queueId],
    );
    // Reset linked revision answer back to pending_marking (no-op for non-revision rows)
    await query(
      `UPDATE revision_answers SET status = 'pending_marking'
       WHERE answer_id = (
         SELECT (payload->>'submissionId')::uuid FROM external_jobs
         WHERE job_id = $1 AND payload->>'assignmentId' = 'revision'
       )`,
      [queueId],
    );
    void triggerQueueProcessor();
    revalidatePath("/ai-queue");
    return { success: true };
  } catch (error) {
    console.error("[ai-queue] Failed to retry item:", error);
    return { success: false, error: "Failed to retry item." };
  }
}

export async function processQueueAction() {
  try {
    await logQueueEvent("info", "Manual process trigger received");
    // Process one item immediately in this request to guarantee some activity
    const result = await processNextQueueItem();
    await logQueueEvent(
      "info",
      `Manual trigger result: ${JSON.stringify(result)}`,
    );

    // If there's more, trigger the background processor
    if (result.remaining > 0) {
      void triggerQueueProcessor();
    } else {
      await scheduleWakeForDelayedJobs();
    }

    revalidatePath("/ai-queue");
    return { success: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("[ai-queue] Failed to trigger processor:", error);
    await logQueueEvent("error", "Manual process trigger failed", {
      error: msg,
    });
    return { success: false };
  }
}

export async function readAiMarkingLogsAction() {
  try {
    const { rows } = await query(
      `SELECT log_id, level, message, metadata, created_at::text as created_at FROM ai_marking_logs ORDER BY created_at DESC LIMIT 100`,
    );
    console.log("[ai-queue] readAiMarkingLogsAction rows found:", rows.length);
    if (rows.length > 0) {
      console.log(
        "[ai-queue] First log sample:",
        JSON.stringify(rows[0], null, 2),
      );
    }
    return { success: true, data: rows };
  } catch (error) {
    console.error("[ai-queue] Failed to read logs:", error);
    return { success: false, error: "Failed to load logs." };
  }
}

/**
 * Chat model calls, recorded by recordModelCall (model-call-log.ts).
 *
 * Failures first, then newest: when something has gone wrong that is what you
 * came to look at, and a chat surface can produce a lot of successful rows in
 * between. Rows age out on the generic 7-day pruneDoneJobs sweep, so this is
 * recent history rather than an archive.
 */
export async function readChatCallsAction() {
  try {
    const { rows } = await query(
      `SELECT job_id,
              updated_at::text                        as created_at,
              model_request->>'surface'               as surface,
              model_request->>'provider'              as provider,
              model_request->>'model'                 as model,
              model_request->'userMessage'->>'text'   as asked,
              (model_request->>'historyTurns')::int   as history_turns,
              model_request->'attachments'            as attachments,
              model_response->'message'->>'text'      as replied,
              (model_response->>'proposalCount')::int as proposals,
              model_response->'raw'->>'text'          as raw_reply,
              duration_ms,
              last_error
         FROM external_jobs
        WHERE job_type = 'chat'
        ORDER BY (last_error IS NOT NULL) DESC, updated_at DESC
        LIMIT 100`,
    );
    return { success: true, data: rows };
  } catch (error) {
    console.error("[ai-queue] Failed to read chat calls:", error);
    return { success: false, error: "Failed to load chat calls." };
  }
}

export async function clearChatCallsAction() {
  try {
    await query(`DELETE FROM external_jobs WHERE job_type = 'chat'`);
    return { success: true };
  } catch (error) {
    console.error("[ai-queue] Failed to clear chat calls:", error);
    return { success: false, error: "Failed to clear chat calls." };
  }
}

export async function clearAiMarkingQueueAction() {
  try {
    await query(`DELETE FROM external_jobs WHERE job_type IN ('ai_mark', 'ai_read')`);
    await logQueueEvent("info", "Queue manually cleared");
    revalidatePath("/ai-queue");
    return { success: true };
  } catch (error) {
    console.error("[ai-queue] Failed to clear queue:", error);
    return { success: false, error: "Failed to clear queue." };
  }
}

export async function clearAiMarkingLogsAction() {
  try {
    await query(`DELETE FROM ai_marking_logs`);
    revalidatePath("/ai-queue");
    return { success: true };
  } catch (error) {
    console.error("[ai-queue] Failed to clear logs:", error);
    return { success: false, error: "Failed to clear logs." };
  }
}
