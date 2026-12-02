import "server-only"

import { createHash } from "node:crypto"

import { query, withDbClient } from "@/lib/db"
import { isDatabaseAssessmentType } from "@/dino.config"
import { logQueueEvent } from "@/lib/ai/marking-log"
import { runSelectQuery } from "@/lib/accdb/query-runner"
import { databaseNameKey } from "@/lib/accdb/section-selectors"
import type { DatabaseSnapshot } from "@/lib/accdb/types"
import { readAssessmentQuestions, type QuestionCriterionMarkInput, type QuestionMarking } from "@/lib/assessment-paper/store"
import type { DatabaseEvidenceReport } from "@/lib/powerpoint-assessment/reading"
import { evaluateQuestionRules, ruleObjectNames, type QuestionRules, type QuestionRulesResult, type RuleDeps } from "@/lib/database-assessment/rules"
import { DatabaseAssessmentActivityBodySchema } from "@/types"

import { ADD_RULES_NOTE, NO_RULES_AT_MARK, noRulesMessage } from "./rule-messages"

// Rule marking for database assessments (migration 154): a question's rules
// (src/lib/database-assessment/rules/) are checked on the pupil's database by
// code, with no model. Per activity, body_data.ruleMarking:
//
//   off      (or absent) the rules never run.
//   shadow   the rules run when the question is marked and their result is
//            stored (submission_question_rule_results); the AI marks as
//            before, its request unchanged.
//   on       a question whose points are all decided (pass or fail) is marked
//            by the rules: the rows go through completeAssessmentQuestionMark
//            as the AI's do, with no model call. Any undecided point, or no
//            rules, and the question goes to the AI as before.
//
// The rules read the snapshot and changes the reader stored for the accdb
// slot (practical_submission_evidence, kind database): the whole snapshot is
// stored, so nothing is read again. The pupil's name is used here only, for a
// rule that looks for it in a report or form; it is never sent to a model,
// stored or logged.
//
// Teacher decisions (02-12-2026): an undecided point sends the question to
// the AI, never holds it; shadow first; estimated checks are accepted; process
// and screenshot points stay with the AI (manual points). Every question the
// AI marks needs rules before shadow or on can be set; a question whose
// points are all manual has rules (they are deliberate).

export const RULE_MARKING_MODES = ["off", "shadow", "on"] as const
export type RuleMarkingMode = (typeof RULE_MARKING_MODES)[number]

export { ADD_RULES_NOTE, NO_RULES_AT_MARK, noRulesMessage }

/** The activity's rule marking mode; 'off' when absent or not a database assessment's body. */
export function ruleMarkingMode(body: unknown): RuleMarkingMode {
  const mode = (body as { ruleMarking?: unknown } | null)?.ruleMarking
  return mode === "shadow" || mode === "on" ? mode : "off"
}

export type RuleCoverage = {
  mode: RuleMarkingMode
  /** Questions the AI marks (not teacher-only). */
  aiMarked: number
  /** Of those, questions with rules. */
  withRules: number
  /** Labels of AI-marked questions with no rules, in paper order. */
  missing: string[]
  /** "Rules: 45 of 68 questions". */
  text: string
}

/** Rule coverage of a database assessment's questions. */
export function ruleCoverage(
  questions: Array<{ label: string; marking: QuestionMarking; rules: unknown }>,
  mode: RuleMarkingMode,
): RuleCoverage {
  const aiMarked = questions.filter((q) => q.marking !== "teacher")
  const missing = aiMarked.filter((q) => q.rules === null || q.rules === undefined).map((q) => q.label)
  const withRules = aiMarked.length - missing.length
  return { mode, aiMarked: aiMarked.length, withRules, missing, text: `Rules: ${withRules} of ${aiMarked.length} questions` }
}

/**
 * The fingerprint of a question's rules, kept with each result so a stale one
 * shows. Keys are sorted first: jsonb does not keep their order.
 */
export function rulesHash(rules: unknown): string {
  const canonical = JSON.stringify(rules, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  )
  return createHash("sha256").update(canonical).digest("hex")
}

/**
 * Set a database assessment's rule marking mode. 'shadow' and 'on' are
 * refused while any question the AI marks has no rules. Returns the coverage.
 */
export async function setRuleMarkingMode(activityId: string, mode: RuleMarkingMode): Promise<RuleCoverage> {
  if (!RULE_MARKING_MODES.includes(mode)) throw new Error(`Unknown rule marking mode ${JSON.stringify(mode)}: use off, shadow or on.`)
  return withDbClient(async (client) => {
    await client.query("BEGIN")
    try {
      const { rows } = await client.query<{ type: string | null; body_data: unknown }>(
        "select type, body_data from activities where activity_id = $1 for update",
        [activityId],
      )
      if (!rows[0]) throw new Error(`Activity ${activityId} not found.`)
      if (!isDatabaseAssessmentType(rows[0].type)) throw new Error("Rule marking is for database assessments only.")
      const { rows: questions } = await client.query<{ label: string; marking: QuestionMarking; rules: unknown }>(
        "select label, marking, rules from activity_questions where activity_id = $1 order by position, label",
        [activityId],
      )
      const coverage = ruleCoverage(questions, mode)
      if (mode !== "off") {
        if (coverage.missing.length > 0) {
          throw new Error(`${noRulesMessage(coverage.missing)} Add rules for each question before you set rule marking to ${mode}.`)
        }
        if (coverage.aiMarked === 0) throw new Error(`No question is marked by AI, so rule marking cannot be set to ${mode}.`)
      }
      if (ruleMarkingMode(rows[0].body_data) !== mode) {
        await client.query(
          `update activities
              set body_data = case when $2::text = 'off' then coalesce(body_data, '{}'::jsonb) - 'ruleMarking'
                                   else jsonb_set(coalesce(body_data, '{}'::jsonb), '{ruleMarking}', to_jsonb($2::text)) end
            where activity_id = $1`,
          [activityId, mode],
        )
      }
      await client.query("COMMIT")
      return coverage
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    }
  })
}

/** A database assessment's mode and rule coverage. */
export async function readRuleCoverage(activityId: string, body: unknown): Promise<RuleCoverage> {
  return ruleCoverage(await readAssessmentQuestions(activityId), ruleMarkingMode(body))
}

/**
 * The rows the rules give a question, one per criterion in order: the passed
 * points' marks fill the criteria in order up to each allocation (as the AI
 * marker is told to file them), then the failed points take the room left,
 * each failed point's fixed comments going to the criteria its marks would
 * have filled. A full criterion has no comments. Only for a decided result
 * whose points add up to the criteria's allocations.
 */
export function ruleMarkRows(
  questionId: string,
  result: QuestionRulesResult,
  criteria: Array<{ successCriteriaId: string; maxMarks: number }>,
): QuestionCriterionMarkInput[] {
  const slots = criteria.map((c) => ({ id: c.successCriteriaId, room: Number(c.maxMarks), awarded: 0, why: [] as string[], how: [] as string[] }))
  let at = 0
  const place = (marks: number, fill: (slot: (typeof slots)[number], n: number) => void) => {
    let left = marks
    while (left > 0 && at < slots.length) {
      const take = Math.min(left, slots[at].room)
      if (take > 0) {
        slots[at].room -= take
        fill(slots[at], take)
        left -= take
      }
      if (slots[at].room === 0) at += 1
    }
  }
  for (const point of result.points.filter((p) => p.status === "pass")) {
    place(point.marks, (slot, n) => {
      slot.awarded += n
    })
  }
  const add = (list: string[], text: string | null) => {
    const line = text?.replace(/\s+/g, " ").trim()
    if (line && !list.includes(line)) list.push(line)
  }
  for (const point of result.points.filter((p) => p.status !== "pass")) {
    place(point.marks, (slot) => {
      add(slot.why, point.why_not_awarded)
      add(slot.how, point.how_to_improve)
    })
  }
  return slots.map((slot) => ({
    questionId,
    successCriteriaId: slot.id,
    awarded: slot.awarded,
    whyNotAwarded: slot.why.length > 0 ? slot.why.join(" ") : null,
    howToImprove: slot.how.length > 0 ? slot.how.join(" ") : null,
  }))
}

/** The teacher-only note a rule mark leaves as marker_evidence: each point, its result and why. */
export function ruleMarkerEvidence(result: QuestionRulesResult): string {
  const lines = result.points.map(
    (p) => `${p.id} (${p.marks} mark${p.marks === 1 ? "" : "s"}): ${p.status}. ${p.reason.replace(/\s+/g, " ").trim()}`,
  )
  return [`Marked by rules, no model call: ${result.awarded} of ${result.total}.`, ...lines].join("\n")
}

/** What the rules did for one mark job, as the job row records it beside the AI's call. */
export type RuleMarkNote = {
  mode: "shadow" | "on"
  /** no_rules: the question has none; not_run: the database was not read; decided / undecided: the result. */
  status: "no_rules" | "not_run" | "decided" | "undecided"
  note?: string
  rulesHash?: string
  awarded?: number
  total?: number
  /** Ids of the points the rules could not decide. */
  undecidedPoints?: string[]
}

/** The job row of a question the rules marked (no model call). */
export type RuleMarkCallRecord = {
  request: {
    marker: "rules"
    mode: "on"
    rulesHash: string
    questionId: string
    label: string
    maxMarks: number
    scType: null
    criteria: Array<{ successCriteriaId: string; allocation: number }>
  }
  response: {
    marker: "rules"
    marksAwarded: number
    criteria: QuestionCriterionMarkInput[]
    points: Array<{ id: string; marks: number; status: string; awarded: number }>
    usage: null
  }
  durationMs: number
}

export type RuleRun =
  | { kind: "marked"; rows: QuestionCriterionMarkInput[]; markerEvidence: string; call: RuleMarkCallRecord; result: QuestionRulesResult }
  | { kind: "to_ai"; note: RuleMarkNote }

/** The query runner the rules use: a saved query by name, run on the snapshot's records. */
export const RULE_QUERY_RUNNER: RuleDeps = {
  runQuery: (snapshot: DatabaseSnapshot, name: string) => {
    const saved = snapshot.queries.find((q) => databaseNameKey(q.name) === databaseNameKey(name))
    return saved ? runSelectQuery(snapshot, saved) : { ok: false, reason: `There is no saved query called ${name}.` }
  },
}

/** The pupil's first and last name, for the rules only (never stored, logged or sent). */
async function pupilNameOf(submissionId: string): Promise<string | null> {
  const { rows } = await query<{ first_name: string | null; last_name: string | null }>(
    "select p.first_name, p.last_name from submissions s join profiles p on p.user_id = s.user_id where s.submission_id = $1",
    [submissionId],
  )
  const name = [rows[0]?.first_name, rows[0]?.last_name].map((part) => part?.trim() ?? "").filter(Boolean).join(" ")
  return name || null
}

/**
 * Store the rules' result for a submission and question, replacing any
 * earlier one, while the job that ran them is still this run's. Always stored
 * not applied: completeAssessmentQuestionMark sets `applied` in the
 * transaction that writes the rules' marks, so a superseded job leaves it false.
 */
async function storeRuleResult(input: {
  jobId: string
  submissionId: string
  questionId: string
  rulesHash: string
  mode: "shadow" | "on"
  result: QuestionRulesResult
}) {
  await query(
    `insert into submission_question_rule_results
       (submission_id, question_id, rules_hash, mode, result, decided, awarded, applied, evaluated_at)
     select $2, $3::uuid, $4, $5, $6::jsonb, $7, $8, false, timezone('utc', now())
      where exists (select 1 from external_jobs where job_id = $1 and status = 'processing')
     on conflict (submission_id, question_id) do update
       set rules_hash = excluded.rules_hash, mode = excluded.mode, result = excluded.result,
           decided = excluded.decided, awarded = excluded.awarded, applied = excluded.applied,
           evaluated_at = excluded.evaluated_at`,
    [
      input.jobId,
      input.submissionId,
      input.questionId,
      input.rulesHash,
      input.mode,
      JSON.stringify(input.result),
      input.result.decided,
      input.result.awarded,
    ],
  )
}

/**
 * Run a question's rules for its mark job (database assessments, mode shadow
 * or on). Returns null when the rules do not apply (mode off, a question that
 * is not to be marked: the AI path deals with it as before); `marked` with
 * the rows when mode is on and every point is decided; else `to_ai` with the
 * note for the AI call's job row. Called before the AI request is prepared,
 * never on a Message Batch reply, so a question parked for a batch has had its
 * rules tried first and they run once per job.
 */
export async function runQuestionRules(
  job: { jobId: string; submissionId: string; questionId: string },
  activityId: string,
): Promise<RuleRun | null> {
  const { rows: activityRows } = await query<{ type: string | null; body_data: unknown }>(
    "select type, body_data from activities where activity_id = $1",
    [activityId],
  )
  const activity = activityRows[0]
  if (!activity || !isDatabaseAssessmentType(activity.type)) return null
  const mode = ruleMarkingMode(activity.body_data)
  if (mode === "off") return null

  const questions = await readAssessmentQuestions(activityId)
  const question = questions.find((q) => q.questionId === job.questionId)
  if (!question || question.marking === "teacher" || !question.markScheme?.trim()) return null
  const { rows: answered } = await query(
    "select 1 from submission_question_answers where submission_id = $1 and question_id = $2 and status not in ('blank', 'unreadable')",
    [job.submissionId, job.questionId],
  )
  // No answer row, a blank one (0 by the read) or one held for the teacher: the AI path deals with it as before.
  if (answered.length === 0) return null

  if (!question.rules) {
    if (mode === "on") {
      await logQueueEvent("info", NO_RULES_AT_MARK, { submissionId: job.submissionId, questionId: job.questionId, label: question.label })
    }
    return { kind: "to_ai", note: { mode, status: "no_rules", note: NO_RULES_AT_MARK } }
  }

  const parsed = DatabaseAssessmentActivityBodySchema.safeParse(activity.body_data ?? {})
  const slot = parsed.success ? parsed.data.uploadSlots.find((s) => s.kind === "accdb")?.key ?? null : null
  const { rows: evidence } = await query<{ report: DatabaseEvidenceReport }>(
    `select report from practical_submission_evidence
      where submission_id = $1 and slot_key = $2 and kind = 'database' and status = 'ok'
      order by extracted_at desc limit 1`,
    [job.submissionId, slot],
  )
  const report = evidence[0]?.report
  if (!report?.snapshot) {
    const note = "The pupil's database was not read, so the rules did not run; marked by AI."
    await logQueueEvent("info", note, { submissionId: job.submissionId, questionId: job.questionId, label: question.label })
    return { kind: "to_ai", note: { mode, status: "not_run", note } }
  }

  const started = Date.now()
  const result = await evaluateQuestionRules(
    question.rules as QuestionRules,
    {
      snapshot: report.snapshot,
      changes: report.changes ?? null,
      pupilName: await pupilNameOf(job.submissionId),
      ruleNames: questions.flatMap((q) => (q.rules ? ruleObjectNames(q.rules as QuestionRules) : [])),
    },
    RULE_QUERY_RUNNER,
  )
  const hash = rulesHash(question.rules)
  await storeRuleResult({ jobId: job.jobId, submissionId: job.submissionId, questionId: job.questionId, rulesHash: hash, mode, result })

  const undecidedPoints = result.points.filter((p) => p.status === "undecided").map((p) => p.id)
  if (mode !== "on" || !result.decided) {
    if (mode === "on") {
      await logQueueEvent("info", `Rules left question ${question.label} undecided; marked by AI`, {
        submissionId: job.submissionId,
        questionId: job.questionId,
        undecidedPoints,
      })
    }
    return {
      kind: "to_ai",
      note: { mode, status: result.decided ? "decided" : "undecided", rulesHash: hash, awarded: result.awarded, total: result.total, undecidedPoints },
    }
  }

  const rows = ruleMarkRows(question.questionId, result, question.criteria)
  return {
    kind: "marked",
    rows,
    markerEvidence: ruleMarkerEvidence(result),
    result,
    call: {
      request: {
        marker: "rules",
        mode: "on",
        rulesHash: hash,
        questionId: question.questionId,
        label: question.label,
        maxMarks: question.maxMarks,
        scType: null,
        criteria: question.criteria.map((c) => ({ successCriteriaId: c.successCriteriaId, allocation: Number(c.maxMarks) })),
      },
      response: {
        marker: "rules",
        marksAwarded: result.awarded,
        criteria: rows,
        points: result.points.map((p) => ({ id: p.id, marks: p.marks, status: p.status, awarded: p.awarded })),
        usage: null,
      },
      durationMs: Date.now() - started,
    },
  }
}

export type StoredRuleResult = {
  questionId: string
  rulesHash: string
  mode: "shadow" | "on"
  result: QuestionRulesResult
  decided: boolean
  awarded: number
  applied: boolean
  evaluatedAt: string
}

/** The stored rule results of a submission, by question. Teacher-only. */
export async function readRuleResults(submissionId: string | null): Promise<Map<string, StoredRuleResult>> {
  if (!submissionId) return new Map()
  const { rows } = await query<{
    question_id: string
    rules_hash: string
    mode: "shadow" | "on"
    result: QuestionRulesResult
    decided: boolean
    awarded: string
    applied: boolean
    evaluated_at: Date
  }>(
    `select question_id::text, rules_hash, mode, result, decided, awarded, applied, evaluated_at
       from submission_question_rule_results where submission_id = $1`,
    [submissionId],
  )
  return new Map(
    rows.map((row) => [
      row.question_id,
      {
        questionId: row.question_id,
        rulesHash: row.rules_hash,
        mode: row.mode,
        result: row.result,
        decided: row.decided,
        awarded: Number(row.awarded),
        applied: row.applied,
        evaluatedAt: new Date(row.evaluated_at).toISOString(),
      },
    ]),
  )
}
