import { randomUUID } from 'node:crypto'

import { query } from '@/lib/db'
import { scheduleWakeForDelayedJobs } from '@/lib/ai/marking-queue'

// A job queued with a delay (a teacher's file change waits 120 s) was never
// picked up when it became due unless some other work happened to trigger the
// queue. scheduleWakeForDelayedJobs sets one timer for the earliest delayed
// job: due + 1 s, capped at 15 minutes ahead; an earlier job moves the timer
// forward, a later one does not; a job of a submission no longer waiting sets
// none. Creates its own pupil, submission and jobs, and removes them; the
// timer never fires (MARKING_QUEUE_SECRET is empty, and it is cleared).
// Run with DATABASE_URL set:
//   npx tsx tests/ai/queue-wake.check.ts

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

type Wake = { at: number; timer: ReturnType<typeof setTimeout> }
const holder = globalThis as unknown as Record<symbol, Wake | undefined>
const WAKE = Symbol.for('dino.markingQueueWake')
const wake = () => holder[WAKE]
function clearWake() {
  const current = wake()
  if (current) clearTimeout(current.timer)
  holder[WAKE] = undefined
}

const tag = randomUUID().slice(0, 8)
const PUPIL = `queue-wake-pupil-${tag}`
let submissionId = ''
const jobs: string[] = []

async function job(secondsAhead: number) {
  const { rows } = await query<{ job_id: string }>(
    `insert into external_jobs (job_type, payload, process_after)
     values ('ai_read', $1::jsonb, now() + make_interval(secs => $2)) returning job_id`,
    [JSON.stringify({ submissionId, assignmentId: `queue-wake-${tag}` }), secondsAhead],
  )
  jobs.push(rows[0].job_id)
  return rows[0].job_id
}

async function otherDelayedJobs() {
  const { rows } = await query<{ n: string }>(
    `select count(*) as n from external_jobs where status = 'pending' and process_after > now() and job_id <> all($1::uuid[])`,
    [jobs],
  )
  return Number(rows[0].n)
}

async function main() {
  if (process.env.MARKING_QUEUE_SECRET) throw new Error('Run with MARKING_QUEUE_SECRET empty: a wake must never trigger a real run.')
  const { rows: [activity] } = await query<{ activity_id: string }>('select activity_id from activities limit 1')
  await query("insert into profiles (user_id, first_name, last_name) values ($1, 'Queue', 'Wake')", [PUPIL])
  const { rows: [sub] } = await query<{ submission_id: string }>(
    `insert into submissions (activity_id, user_id, attempt_number, body, submitted_at, mark_status)
     values ($1, $2, 1, '{}'::json, now(), 'waiting') returning submission_id`,
    [activity.activity_id, PUPIL],
  )
  submissionId = sub.submission_id
  try {
    if ((await otherDelayedJobs()) > 0) {
      console.log('SKIP the database has other delayed jobs; the wake would follow them')
    } else {
      clearWake()
      await scheduleWakeForDelayedJobs()
      check('no delayed job: no wake', wake() === undefined)

      await job(120)
      await scheduleWakeForDelayedJobs()
      const first = wake()
      const expected = Date.now() + 121_000
      check('a job due in 120 s: wake about 121 s ahead', !!first && Math.abs(first.at - expected) < 3000, String(first && first.at - Date.now()))

      await job(30)
      await scheduleWakeForDelayedJobs()
      check('an earlier job moves the wake forward', !!wake() && Math.abs(wake()!.at - (Date.now() + 31_000)) < 3000, String(wake() && wake()!.at - Date.now()))
      const forward = wake()!.at

      await job(300)
      await scheduleWakeForDelayedJobs()
      check('a later job leaves the wake where it is', wake()?.at === forward)

      clearWake()
      await query('delete from external_jobs where job_id = any($1::uuid[])', [jobs.splice(0)])
      await job(3600)
      await scheduleWakeForDelayedJobs()
      check('a job an hour away: wake capped at 15 minutes', !!wake() && Math.abs(wake()!.at - (Date.now() + 15 * 60_000)) < 3000, String(wake() && wake()!.at - Date.now()))

      clearWake()
      await query("update submissions set mark_status = 'marked' where submission_id = $1", [submissionId])
      await scheduleWakeForDelayedJobs()
      check('a submission no longer waiting: no wake', wake() === undefined)
    }
  } finally {
    clearWake()
    await query('delete from external_jobs where job_id = any($1::uuid[])', [jobs])
    await query('delete from submissions where submission_id = $1', [submissionId])
    await query('delete from profiles where user_id = $1', [PUPIL])
  }
  console.log(failed === 0 ? 'ALL PASSED' : `${failed} FAILED`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
