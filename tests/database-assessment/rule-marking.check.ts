import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { query } from '@/lib/db'
import type { ModelRequest } from '@/lib/ai/model-client'
import { ASSESSMENT_SCRIPTS_BUCKET } from '@/lib/assessment-paper/files'
import type { ModelJsonCall } from '@/lib/assessment-paper/reading'
import { completeAssessmentQuestionMark, setAssessmentQuestions, setTeacherQuestionCriterionMark, type AssessmentQuestionInput } from '@/lib/assessment-paper/store'
import { readAssessmentPaperSetup } from '@/lib/assessment-paper/setup'
import {
  NO_RULES_AT_MARK,
  noRulesMessage,
  readRuleCoverage,
  ruleCoverage,
  ruleMarkRows,
  rulesHash,
  setRuleMarkingMode,
} from '@/lib/database-assessment/rule-marking'
import type { QuestionRulesResult } from '@/lib/database-assessment/rules'
import { createActivity } from '@/lib/mcp/activities'
import { LESSONS_BUCKET, handInPowerPointAssessment, storePracticalFile } from '@/lib/powerpoint-assessment/files'
import { runPowerPointMarkJob, runPowerPointReadJob } from '@/lib/powerpoint-assessment/jobs'
import { defaultDatabaseAssessmentBody, defaultPowerPointAssessmentBody } from '@/lib/practical-assessment/types'
import { createLocalStorageClient } from '@/lib/storage/local-storage'
import { restoreBatchSwitch, turnBatchSwitchOff } from '../ai/batch-switch'

// Rule marking of a database assessment (migration 154), with the model call
// stubbed (never a real one): the pure parts (coverage, the "No rules
// provided" message, how rule marks fill the criteria and where the failed
// points' comments go); rules refused on a PowerPoint assessment and the mode
// refused on one; shadow and on refused while a question the AI marks has no
// rules (a question with only manual points counts as having rules); the
// lesson editor's setup carries the coverage. Then the Palm Grove Vets model
// answer is handed in and read, and its questions marked through
// runPowerPointMarkJob:
//   shadow  every question calls the (fake) model, and each question with
//           rules has its result stored (applied false);
//   on      a question whose points are all decided is marked by the rules
//           with no model call (criteria rows, the failed point's comments,
//           marker_evidence, ai_awarded, the job row says marker "rules"); a
//           question with an undecided point calls the model, with the rule
//           result stored and the undecided points named; a question with no
//           rules calls the model and the log and job row say "No rules
//           provided for this question; marked by AI"; a teacher's row is
//           kept; the re-mark replaces the result row.
// The pupil's name never reaches the job rows, the result rows or the log.
// Creates its own unit, lesson, activities, class and pupil, and removes them.
// Run with DATABASE_URL set (and MARKING_QUEUE_SECRET empty):
//   npx tsx tests/database-assessment/rule-marking.check.ts

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

async function refused(run: () => Promise<unknown> | unknown, pattern: RegExp): Promise<[boolean, string]> {
  try {
    await run()
    return [false, 'not refused']
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return [pattern.test(message), message]
  }
}

const FIXTURES = path.join(process.cwd(), 'tests', 'fixtures', 'database')
const tag = randomUUID().slice(0, 8)
const UNIT = `db-r-check-unit-${tag}`
const LESSON = `db-r-check-lesson-${tag}`
const ACT = randomUUID()
const GROUP = `db-r-check-group-${tag}`
const PUPIL = `db-r-check-pupil-${tag}`
// A name nothing else contains, so the privacy checks can look for it.
const FIRST = `Zebedee${tag}`
const LAST = `Quillfeather${tag}`

const TEMPLATE_FILE = 'EVIDENCE.docx'
const START_FILE = 'PALM GROVE VETS.accdb'

async function setUp() {
  const { rows: [{ subject }] } = await query<{ subject: string }>('select subject from subjects limit 1')
  await query('insert into profiles (user_id, first_name, last_name) values ($1, $2, $3)', [PUPIL, FIRST, LAST])
  await query("insert into user_roles (user_id, role_id) values ($1, 'pupil')", [PUPIL])
  await query('insert into units (unit_id, title, subject) values ($1, $2, $3)', [UNIT, `Rule marking unit ${tag}`, subject])
  await query(
    "insert into lessons (lesson_id, unit_id, title, order_by, kind) values ($1, $2, 'Rule marking check', 0, 'standard')",
    [LESSON, UNIT],
  )
  await query(
    "insert into activities (activity_id, lesson_id, type, title, body_data, order_by) values ($1, $2, 'database-assessment', 'Database task', $3::jsonb, 0)",
    [ACT, LESSON, JSON.stringify({ ...defaultDatabaseAssessmentBody(), evidenceTemplateFile: TEMPLATE_FILE, startingDatabaseFile: START_FILE })],
  )
  await query('insert into groups (group_id, subject) values ($1, $2)', [GROUP, subject])
  await query('insert into group_membership (group_id, user_id) values ($1, $2)', [GROUP, PUPIL])
  await query(
    "insert into planner_assignments (group_id, lesson_id, week_start_date, day, period, feedback_visible) values ($1, $2, current_date, 'sunday', 1, false)",
    [GROUP, LESSON],
  )
}

async function tearDown() {
  for (const [bucket, prefix] of [[ASSESSMENT_SCRIPTS_BUCKET, ACT], [LESSONS_BUCKET, `${LESSON}/`]] as const) {
    const { rows } = await query<{ scope_path: string; file_name: string }>(
      'select scope_path, file_name from stored_files where bucket = $1 and scope_path like $2',
      [bucket, `${prefix}%`],
    )
    const paths = rows.map((f) => `${f.scope_path}/${f.file_name}`)
    if (paths.length > 0) await createLocalStorageClient(bucket).remove(paths)
    await query('delete from stored_files where bucket = $1 and scope_path like $2', [bucket, `${prefix}%`])
  }
  await rm(path.join(process.cwd(), 'files', ASSESSMENT_SCRIPTS_BUCKET, ACT), { recursive: true, force: true })
  await rm(path.join(process.cwd(), 'files', LESSONS_BUCKET, LESSON), { recursive: true, force: true })
  await query("delete from external_jobs where payload->>'submissionId' in (select submission_id from submissions where user_id = $1)", [PUPIL])
  await query('delete from submissions where user_id = $1', [PUPIL])
  await query('delete from planner_assignments where lesson_id = $1', [LESSON])
  await query('delete from activities where lesson_id = $1', [LESSON])
  await query('delete from lessons where lesson_id = $1', [LESSON])
  await query('delete from units where unit_id = $1', [UNIT])
  await query('delete from group_membership where group_id = $1', [GROUP])
  await query('delete from groups where group_id = $1', [GROUP])
  await query('delete from user_roles where user_id = $1', [PUPIL])
  await query('delete from profiles where user_id = $1', [PUPIL])
}

type Job = { jobId: string; submissionId: string; assignmentId: string; questionId: string }

async function claimMarks(submissionId: string): Promise<Job[]> {
  const { rows } = await query<{ job_id: string; assignment_id: string; question_id: string }>(
    `update external_jobs set status = 'processing', updated_at = now()
      where job_type = 'ai_mark' and status = 'pending' and payload->>'submissionId' = $1
      returning job_id, payload->>'assignmentId' as assignment_id, payload->>'questionId' as question_id`,
    [submissionId],
  )
  return rows.map((r) => ({ jobId: r.job_id, submissionId, assignmentId: r.assignment_id, questionId: r.question_id }))
}

/** A fake model: records which part it was asked to mark and gives each criterion its full allocation. */
function fakeModel(asked: string[]) {
  const call: ModelJsonCall = async (request: ModelRequest) => {
    const prompt = request.parts.find((part) => part.text?.startsWith('PART '))?.text ?? ''
    asked.push(/^PART (\S+) /.exec(prompt)?.[1] ?? '?')
    const criteria = [...prompt.matchAll(/success_criteria_id "([^"]+)" \(topic: [^)]*\): holds 0 to (\d+)\./g)].map((m) => ({
      success_criteria_id: m[1],
      awarded: Number(m[2]),
      why_not_awarded: '',
      how_to_improve: '',
    }))
    const data = { evidence_note: 'AI note.', criteria }
    return { data: data as never, raw: JSON.stringify(data), durationMs: 5, attempts: 1 }
  }
  return call
}

const point = (id: string, check: unknown, marks = 1) => ({
  id,
  marks,
  check,
  why_not_awarded: `You missed ${id}.`,
  how_to_improve: `Do ${id} next time.`,
})
const has = (table: string) => ({ kind: 'table_exists', table })

async function main() {
  // --- Pure ---------------------------------------------------------------------
  check('noRulesMessage', noRulesMessage(['1a', '1b']) === 'No rules provided for questions: 1a, 1b.')
  check('rulesHash ignores key order (jsonb reorders keys)',
    rulesHash({ points: [{ id: 'a', marks: 1 }] }) === rulesHash({ points: [{ marks: 1, id: 'a' }] })
      && rulesHash({ points: [{ id: 'a', marks: 1 }] }) !== rulesHash({ points: [{ id: 'a', marks: 2 }] }))
  const cov = ruleCoverage([
    { label: '1a', marking: 'ai', rules: { points: [] } },
    { label: '1b', marking: 'ai_check', rules: null },
    { label: 'B1', marking: 'teacher', rules: null },
  ], 'off')
  check('coverage: teacher-marked questions are left out', cov.aiMarked === 2 && cov.withRules === 1 && cov.text === 'Rules: 1 of 2 questions'
    && JSON.stringify(cov.missing) === '["1b"]', JSON.stringify(cov))
  const result = (statuses: Array<[string, number, 'pass' | 'fail']>): QuestionRulesResult => {
    const points = statuses.map(([id, marks, status]) => ({
      id, marks, status, awarded: status === 'pass' ? marks : 0, reason: `${id} ${status}`,
      why_not_awarded: status === 'fail' ? `Why ${id}.` : null, how_to_improve: status === 'fail' ? `How ${id}.` : null,
    }))
    const total = points.reduce((n, p) => n + p.marks, 0)
    const awarded = points.reduce((n, p) => n + p.awarded, 0)
    return { points, total, awarded, undecided_marks: 0, decided: true }
  }
  let rows = ruleMarkRows('q', result([['a', 1, 'fail'], ['b', 2, 'pass'], ['c', 1, 'fail']]), [
    { successCriteriaId: 'X', maxMarks: 2 },
    { successCriteriaId: 'Y', maxMarks: 2 },
  ])
  check('rule marks fill the criteria in order: passed marks first',
    rows.map((r) => `${r.successCriteriaId}:${r.awarded}`).join(',') === 'X:2,Y:0', JSON.stringify(rows))
  check('…the failed points\' comments go where their marks would have been, joined',
    rows[0].whyNotAwarded === null && rows[1].whyNotAwarded === 'Why a. Why c.' && rows[1].howToImprove === 'How a. How c.', JSON.stringify(rows))
  rows = ruleMarkRows('q', result([['a', 2, 'fail'], ['b', 1, 'pass']]), [
    { successCriteriaId: 'X', maxMarks: 1 },
    { successCriteriaId: 'Y', maxMarks: 2 },
  ])
  check('…a failed point spanning two criteria comments on both',
    rows.map((r) => `${r.successCriteriaId}:${r.awarded}:${r.whyNotAwarded ?? '-'}`).join(',') === 'X:1:-,Y:0:Why a.', JSON.stringify(rows))

  const modelDb = await readFile(path.join(FIXTURES, 'palm-grove-model-answer.accdb'))
  const startDb = await readFile(path.join(FIXTURES, 'palm-grove-start.accdb'))
  const evidenceDoc = await readFile(path.join(FIXTURES, 'palm-grove-evidence-model-answer.docx'))
  const template = await readFile(path.join(FIXTURES, 'palm-grove-evidence-template.docx'))
  const { rows: scs } = await query<{ success_criteria_id: string }>(
    `select sc.success_criteria_id from success_criteria sc
      where sc.learning_objective_id = (select learning_objective_id from success_criteria
                                          group by 1 having count(*) >= 2 limit 1)
      order by sc.success_criteria_id limit 2`,
  )
  const [A, B] = scs.map((s) => s.success_criteria_id)

  await turnBatchSwitchOff()
  await setUp()
  try {
    // --- Rules and the mode only on database assessments ---------------------------
    const ppt = await createActivity(LESSON, 'powerpoint-assessment', 'Slides task', defaultPowerPointAssessmentBody())
    let [ok, detail] = await refused(() => setAssessmentQuestions(ppt.activity_id, [{
      label: 'P1', maxMarks: 1, markScheme: 'MS', evidence: [{ source: 'presentation', slot: 'presentation' }],
      criteria: [{ successCriteriaId: A, maxMarks: 1 }], rules: { points: [point('p', has('X'))] },
    }]), /Question "P1": marking rules are for database assessments only/)
    check('rules on a PowerPoint assessment are refused', ok, detail)
    ;[ok, detail] = await refused(() => setRuleMarkingMode(ppt.activity_id, 'shadow'), /database assessments only/)
    check('rule marking cannot be set on a PowerPoint assessment', ok, detail)

    const lessons = createLocalStorageClient(LESSONS_BUCKET)
    await lessons.upload(`lessons/${LESSON}/activities/${ACT}/${TEMPLATE_FILE}`, template, { contentType: 'application/octet-stream' })
    await lessons.upload(`lessons/${LESSON}/activities/${ACT}/${START_FILE}`, startDb, { contentType: 'application/octet-stream' })

    const db = (sections: string[]) => [{ source: 'database', slot: 'database', sections }]
    const q = (label: string, criteria: Array<{ successCriteriaId: string; maxMarks: number }>, rules: unknown): AssessmentQuestionInput => ({
      label,
      maxMarks: criteria.reduce((n, c) => n + c.maxMarks, 0),
      markScheme: `Mark scheme for ${label}.`,
      evidence: db(['tables']),
      criteria,
      rules,
    })
    // R2: one point passes, one fails (decided). RU: a manual point (undecided).
    // NR: no rules. RT: two points that pass; a teacher marks its second criterion.
    const R2 = { points: [point('owners', has('OWNERS')), point('nope', has('NO SUCH TABLE'))] }
    const RU = { points: [point('shot', { kind: 'manual', reason: 'The screenshot shows it.' })] }
    const RT = { points: [point('owners', has('OWNERS')), point('pets', has('PETS'))] }
    const NR = { points: [point('pets', has('PETS'))] }
    const questions = [
      q('R2', [{ successCriteriaId: A, maxMarks: 1 }, { successCriteriaId: B, maxMarks: 1 }], R2),
      q('RU', [{ successCriteriaId: A, maxMarks: 1 }], RU),
      q('NR', [{ successCriteriaId: A, maxMarks: 1 }], null),
      q('RT', [{ successCriteriaId: A, maxMarks: 1 }, { successCriteriaId: B, maxMarks: 1 }], RT),
      { ...q('TO', [{ successCriteriaId: B, maxMarks: 1 }], undefined), marking: 'teacher' as const },
    ]
    const saved = await setAssessmentQuestions(ACT, questions)
    const idOf = (label: string) => saved.find((s) => s.label === label)!.questionId
    const labelOf = (id: string) => saved.find((s) => s.questionId === id)?.label ?? '?'

    // --- Coverage and the mode ----------------------------------------------------------
    const bodyOf = async () => (await query<{ body_data: unknown }>('select body_data from activities where activity_id = $1', [ACT])).rows[0].body_data
    const coverage = await readRuleCoverage(ACT, await bodyOf())
    check('coverage: 3 of 4 AI-marked questions, a manual-only question counts as having rules',
      coverage.text === 'Rules: 3 of 4 questions' && JSON.stringify(coverage.missing) === '["NR"]', JSON.stringify(coverage))
    for (const mode of ['shadow', 'on'] as const) {
      ;[ok, detail] = await refused(() => setRuleMarkingMode(ACT, mode), /^No rules provided for questions: NR\. Add rules for each question before you set rule marking to/)
      check(`rule marking ${mode} is refused while NR has no rules`, ok, detail)
    }
    const setup = await readAssessmentPaperSetup(ACT)
    check('the editor\'s setup carries the coverage and has_rules per question',
      setup.ruleMarking?.text === 'Rules: 3 of 4 questions' && setup.ruleMarking.mode === 'off'
        && setup.questions.find((x) => x.label === 'NR')?.hasRules === false && setup.questions.find((x) => x.label === 'R2')?.hasRules === true,
      JSON.stringify(setup.ruleMarking))
    await setAssessmentQuestions(ACT, questions.map((x) => (x.label === 'NR' ? { ...x, rules: NR } : x)))
    await setRuleMarkingMode(ACT, 'shadow')
    check('with rules on every AI-marked question, shadow is set', (await bodyOf() as { ruleMarking?: string }).ruleMarking === 'shadow')

    // A body save never changes the mode (it is set only by setRuleMarkingMode).
    const { updateActivity } = await import('@/lib/mcp/activities')
    await updateActivity(ACT, { bodyPatch: { ruleMarking: 'on', instructions: 'Do the tasks.' } })
    check('a body save keeps the stored mode', (await bodyOf() as { ruleMarking?: string }).ruleMarking === 'shadow', JSON.stringify(await bodyOf()))

    // --- Hand in and read ------------------------------------------------------------
    const store = (slotKey: string, bytes: Buffer, originalName: string) =>
      storePracticalFile({ activityId: ACT, pupilId: PUPIL, slotKey, bytes, originalName, uploadedBy: PUPIL })
    await store('database', modelDb, `db-${tag}.accdb`)
    await store('evidence', evidenceDoc, `evidence-${tag}.docx`)
    await handInPowerPointAssessment(ACT, PUPIL, { userId: PUPIL, isTeacher: false })
    const { rows: [sub] } = await query<{ submission_id: string }>(
      'select submission_id from submissions where activity_id = $1 and user_id = $2', [ACT, PUPIL])
    const { rows: [readJob] } = await query<{ job_id: string; assignment_id: string }>(
      `update external_jobs set status = 'processing' where job_type = 'ai_read' and status = 'pending' and payload->>'submissionId' = $1
       returning job_id, payload->>'assignmentId' as assignment_id`, [sub.submission_id])
    const read = await runPowerPointReadJob({ jobId: readJob.job_id, submissionId: sub.submission_id, assignmentId: readJob.assignment_id })
    check('the read is not held', read.held === null, String(read.held))

    // --- Shadow: rules recorded, the AI marks everything ------------------------------------
    let asked: string[] = []
    let jobs = await claimMarks(sub.submission_id)
    for (const job of jobs) await runPowerPointMarkJob(job, fakeModel(asked))
    check('shadow: every AI-marked question goes to the model', asked.sort().join(',') === 'NR,R2,RT,RU', asked.join(','))
    const results = async () => (await query<{ question_id: string; mode: string; decided: boolean; awarded: string; applied: boolean; result: any; evaluated_at: Date; rules_hash: string }>(
      'select question_id::text, mode, decided, awarded, applied, result, evaluated_at, rules_hash from submission_question_rule_results where submission_id = $1',
      [sub.submission_id])).rows
    let stored = await results()
    const resultOf = (label: string) => stored.find((r) => r.question_id === idOf(label))
    check('shadow: a result per question with rules, none applied',
      stored.length === 4 && stored.every((r) => r.mode === 'shadow' && !r.applied), JSON.stringify(stored.map((r) => [labelOf(r.question_id), r.mode, r.applied])))
    check('shadow: R2 decided, 1 of 2; RU undecided',
      resultOf('R2')?.decided === true && Number(resultOf('R2')?.awarded) === 1
        && resultOf('R2')?.result.points.map((p: any) => p.status).join(',') === 'pass,fail'
        && resultOf('RU')?.decided === false, JSON.stringify(resultOf('R2')?.result))
    const jobRows = async () => (await query<{ model_request: any; model_response: any; last_error: string | null }>(
      `select model_request, model_response, last_error from external_jobs
        where job_type = 'ai_mark' and payload->>'submissionId' = $1 and model_request is not null`, [sub.submission_id])).rows
    let marked = await jobRows()
    const rowFor = (label: string, rowsNow = marked) => rowsNow.filter((r) => r.model_request.label === label)
    check('shadow: the AI\'s job rows note what the rules did',
      rowFor('R2')[0]?.model_request.rules?.mode === 'shadow' && rowFor('R2')[0]?.model_request.rules?.status === 'decided'
        && rowFor('RU')[0]?.model_request.rules?.status === 'undecided'
        && JSON.stringify(rowFor('RU')[0]?.model_request.rules?.undecidedPoints) === '["shot"]',
      JSON.stringify(rowFor('R2')[0]?.model_request.rules))
    check('shadow: the AI\'s marks stand (full marks from the fake model)', await (async () => {
      const { rows: m } = await query<{ awarded: number; provenance: string }>(
        'select awarded, provenance from submission_question_criterion_marks where submission_id = $1 and question_id = $2', [sub.submission_id, idOf('R2')])
      return m.length === 2 && m.every((r) => Number(r.awarded) === 1 && r.provenance === 'ai')
    })())
    const firstEvaluated = new Map(stored.map((r) => [r.question_id, new Date(r.evaluated_at).getTime()]))

    // --- On: rules mark what they decide -------------------------------------------------------
    await setRuleMarkingMode(ACT, 'on')
    // NR loses its rules after the mode is set: at mark time it goes to the AI with the note.
    await setAssessmentQuestions(ACT, questions.map((x) => (x.label === 'NR' ? { ...x, rules: null } : x)))
    await setTeacherQuestionCriterionMark(sub.submission_id, idOf('RT'), B, 0, 'Teacher: not quite.')
    // A fresh model call each (no stored mark to reuse), and a mark job per question again.
    await query('delete from submission_question_mark_requests where submission_id = $1', [sub.submission_id])
    await query(
      `insert into external_jobs (job_type, status, payload)
       select 'ai_mark', 'pending', jsonb_build_object('submissionId', $1::text, 'assignmentId', $2::text, 'questionId', q.question_id::text)
         from activity_questions q where q.activity_id = $3 and q.marking <> 'teacher'`,
      [sub.submission_id, jobs[0].assignmentId, ACT],
    )
    asked = []
    jobs = await claimMarks(sub.submission_id)
    for (const job of jobs) await runPowerPointMarkJob(job, fakeModel(asked))
    check('on: R2 and RT are marked by their rules, RU (undecided) and NR (no rules) by the model',
      asked.sort().join(',') === 'NR,RU', asked.join(','))

    const { rows: marks } = await query<{ question_id: string; success_criteria_id: string; awarded: number; provenance: string; ai_awarded: number | null; why_not_awarded: string | null; how_to_improve: string | null }>(
      `select question_id::text, success_criteria_id, awarded, provenance, ai_awarded, why_not_awarded, how_to_improve
         from submission_question_criterion_marks where submission_id = $1`, [sub.submission_id])
    const mark = (label: string, sc: string) => marks.find((m) => m.question_id === idOf(label) && m.success_criteria_id === sc)
    check('on: R2\'s rows: the passed point on the first criterion, the failed one on the second with its comments',
      Number(mark('R2', A)?.awarded) === 1 && mark('R2', A)?.why_not_awarded === null
        && Number(mark('R2', B)?.awarded) === 0 && mark('R2', B)?.why_not_awarded === 'You missed nope.' && mark('R2', B)?.how_to_improve === 'Do nope next time.'
        && mark('R2', A)?.provenance === 'ai' && Number(mark('R2', B)?.ai_awarded) === 0 && Number(mark('R2', A)?.ai_awarded) === 1,
      JSON.stringify([mark('R2', A), mark('R2', B)]))
    check('on: RT keeps the teacher\'s row; the rules mark the other criterion',
      mark('RT', B)?.provenance === 'teacher' && Number(mark('RT', B)?.awarded) === 0
        && mark('RT', A)?.provenance === 'ai' && Number(mark('RT', A)?.awarded) === 1, JSON.stringify([mark('RT', A), mark('RT', B)]))
    const { rows: answers } = await query<{ question_id: string; marker_evidence: string | null }>(
      'select question_id::text, marker_evidence from submission_question_answers where submission_id = $1', [sub.submission_id])
    const evidenceOf = (label: string) => answers.find((a) => a.question_id === idOf(label))?.marker_evidence ?? ''
    check('on: marker_evidence gives the rule reasons (teacher-only)',
      evidenceOf('R2').startsWith('Marked by rules, no model call: 1 of 2.') && /nope \(1 mark\): fail\./.test(evidenceOf('R2'))
        && evidenceOf('RU') === 'AI note.', evidenceOf('R2'))

    marked = await jobRows()
    const r2Rows = rowFor('R2', marked).filter((r) => r.model_request.marker === 'rules')
    check('on: R2\'s job row says marker "rules", the rules hash and no usage',
      r2Rows.length === 1 && /^[0-9a-f]{64}$/.test(r2Rows[0].model_request.rulesHash) && r2Rows[0].model_response.marker === 'rules'
        && r2Rows[0].model_response.usage === null && r2Rows[0].model_response.marksAwarded === 1 && !('model' in r2Rows[0].model_request),
      JSON.stringify(r2Rows[0]?.model_request))
    const nrRows = rowFor('NR', marked).filter((r) => r.model_request.rules?.status === 'no_rules')
    check('on: NR\'s job row says "No rules provided for this question; marked by AI"',
      nrRows.length === 1 && nrRows[0].model_request.rules.note === NO_RULES_AT_MARK && nrRows[0].model_request.model, JSON.stringify(nrRows[0]?.model_request.rules))
    const ruRows = rowFor('RU', marked).filter((r) => r.model_request.rules?.mode === 'on')
    check('on: RU\'s AI job row names its undecided point',
      ruRows.length === 1 && ruRows[0].model_request.rules.status === 'undecided' && JSON.stringify(ruRows[0].model_request.rules.undecidedPoints) === '["shot"]',
      JSON.stringify(ruRows[0]?.model_request.rules))
    const { rows: logs } = await query<{ level: string; message: string; metadata: any }>(
      'select level, message, metadata from ai_marking_logs where metadata::text like $1 order by created_at',
      [`%${sub.submission_id}%`])
    check('on: the log says NR had no rules and RU was left undecided, and that R2 was marked by rules',
      logs.some((l) => l.message === NO_RULES_AT_MARK && l.metadata.label === 'NR')
        && logs.some((l) => l.message === 'Rules left question RU undecided; marked by AI' && JSON.stringify(l.metadata.undecidedPoints) === '["shot"]')
        && logs.some((l) => l.message.startsWith('Marked by rules: question ') && l.metadata.questionId === idOf('R2')),
      JSON.stringify(logs.map((l) => l.message)))

    stored = await results()
    check('on: the re-mark replaced the result rows (one per question, mode on, newer)',
      stored.length === 4 && resultOf('R2')?.mode === 'on' && resultOf('R2')?.applied === true
        && resultOf('RU')?.applied === false && resultOf('RT')?.applied === true
        && new Date(resultOf('R2')!.evaluated_at).getTime() > firstEvaluated.get(idOf('R2'))!,
      JSON.stringify(stored.map((r) => [labelOf(r.question_id), r.mode, r.applied])))
    check('on: NR\'s result is the shadow run\'s (not run again without rules)', resultOf('NR')?.mode === 'shadow')

    const { rows: [subNow] } = await query<{ mark_status: string | null }>('select mark_status from submissions where submission_id = $1', [sub.submission_id])
    check('the submission is marked once every job is done', subNow.mark_status === 'marked', String(subNow.mark_status))

    // A superseded rule mark (its job no longer processing) leaves the stored result not applied.
    await query('update submission_question_rule_results set applied = false where submission_id = $1 and question_id = $2', [sub.submission_id, idOf('R2')])
    const { rows: [staleJob] } = await query<{ job_id: string }>(
      `insert into external_jobs (job_type, status, payload)
       values ('ai_mark', 'pending', jsonb_build_object('submissionId', $1::text, 'questionId', $2::text)) returning job_id`,
      [sub.submission_id, idOf('R2')],
    )
    const superseded = await completeAssessmentQuestionMark({
      submissionId: sub.submission_id,
      jobId: staleJob.job_id,
      rows: [],
      ruleApplied: { questionId: idOf('R2'), rulesHash: resultOf('R2')!.rules_hash },
    })
    await query('delete from external_jobs where job_id = $1', [staleJob.job_id])
    stored = await results()
    check('a superseded rule mark leaves its result not applied', superseded.superseded === true && resultOf('R2')?.applied === false,
      JSON.stringify([superseded.superseded, resultOf('R2')?.applied]))

    // A crash in the rules (stored rules the evaluator cannot walk) falls back to the AI; the job does not fail.
    await query(`update activity_questions set rules = '{"points": null}'::jsonb where question_id = $1`, [idOf('R2')])
    await query(
      `insert into external_jobs (job_type, status, payload)
       values ('ai_mark', 'pending', jsonb_build_object('submissionId', $1::text, 'assignmentId', $2::text, 'questionId', $3::text))`,
      [sub.submission_id, jobs[0].assignmentId, idOf('R2')],
    )
    await query('delete from submission_question_mark_requests where submission_id = $1', [sub.submission_id])
    asked = []
    for (const job of await claimMarks(sub.submission_id)) await runPowerPointMarkJob(job, fakeModel(asked))
    const { rows: crashLogs } = await query<{ level: string }>(
      `select level from ai_marking_logs where message = 'The rules could not run; marked by AI' and metadata->>'submissionId' = $1`, [sub.submission_id])
    check('a crash in the rules: the AI marks the question and the log says so', asked.join(',') === 'R2' && crashLogs.length === 1 && crashLogs[0].level === 'warn',
      JSON.stringify([asked, crashLogs]))

    // --- Privacy -------------------------------------------------------------------------------
    const everything = JSON.stringify([marked, stored, logs])
    check('the pupil\'s name is in no job row, result row or log line', !everything.includes(FIRST) && !everything.includes(LAST))
  } finally {
    await tearDown()
    await restoreBatchSwitch()
  }

  const { rows: [{ left }] } = await query<{ left: number }>(
    `select (select count(*) from units where unit_id = $1)
          + (select count(*) from activities where lesson_id = $2)
          + (select count(*) from submissions where user_id = $3)
          + (select count(*) from submission_question_rule_results r where not exists (select 1 from submissions s where s.submission_id = r.submission_id)) as left`,
    [UNIT, LESSON, PUPIL],
  )
  check('cleaned up', Number(left) === 0, String(left))
  console.log(failed === 0 ? 'ALL PASSED' : `${failed} FAILED`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  tearDown().then(restoreBatchSwitch).finally(() => process.exit(1))
})
