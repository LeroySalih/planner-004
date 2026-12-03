import { randomBytes } from 'node:crypto'

import { query } from '@/lib/db'
import {
  KEYED_COLUMNS,
  LEFT_COLUMNS,
  MOVED_COLUMNS,
  MergeRefusedError,
  chooseDefaultKeep,
  findLikelyDuplicatePupils,
  mergePupilAccounts,
  readMergeAccountSummaries,
  searchPupilsForMerge,
} from '@/lib/pupil-merge/store'

// Merging duplicate pupil accounts (src/lib/pupil-merge/store.ts) against the
// dev database. Own test profiles, groups and rows, deleted at the end.
// Run: npx tsx tests/pupil-merge/merge.check.ts

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
}

const run = randomBytes(4).toString('hex')
const keepId = `merge-keep-${run}`
const mergeId = `merge-dup-${run}`
const staffId = `merge-staff-${run}`
const otherId = `merge-other-${run}`
const keepEmail = `keep.${run}@example.test`
const mergeEmail = `dup.${run}@example.test`
const surname = `Mergetest${run}`
const groupShared = `zz-merge-${run}-shared`
const groupOnlyMerged = `zz-merge-${run}-dup`
const lesson = `merge-lesson-${run}`
const act = (n: number) => `merge-act-${run}-${n}`

const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9, 0, 0)).toISOString()

async function setup() {
  await query(`insert into roles (role_id) values ('pupil'), ('teacher'), ('admin') on conflict do nothing`)
  await query(
    `insert into profiles (user_id, first_name, last_name, email) values
       ($1, 'Ada', $5, $6), ($2, 'Ada', $5, $7), ($3, 'Staff', $5, null), ($4, 'Other', $5, null)`,
    [keepId, mergeId, staffId, otherId, surname, keepEmail, mergeEmail],
  )
  await query(
    `insert into user_roles (user_id, role_id) values ($1, 'pupil'), ($2, 'pupil'), ($3, 'teacher'), ($4, 'pupil')`,
    [keepId, mergeId, staffId, otherId],
  )
  await query(`insert into groups (group_id, subject, active) values ($1, 'Test', true), ($2, 'Test', true)`, [
    groupShared,
    groupOnlyMerged,
  ])
  await query(`insert into group_membership (group_id, user_id) values ($1, $3), ($1, $4), ($2, $4)`, [
    groupShared,
    groupOnlyMerged,
    keepId,
    mergeId,
  ])

  // The "keep" account signs in less: 2 against 5.
  for (let i = 0; i < 2; i += 1) {
    await query(`insert into pupil_sign_in_history (pupil_id, url, signed_in_at) values ($1, '/', $2)`, [keepId, day(1 + i)])
  }
  for (let i = 0; i < 5; i += 1) {
    await query(`insert into pupil_sign_in_history (pupil_id, url, signed_in_at) values ($1, '/', $2)`, [mergeId, day(1 + i)])
  }

  const sub = (id: string, user: string, activity: string, attempt: number, at: string, body: unknown, flagged = false) =>
    query(
      `insert into submissions (submission_id, activity_id, user_id, attempt_number, submitted_at, body, is_flagged)
       values ($1, $2, $3, $4, $5, $6::json, $7)`,
      [id, activity, user, attempt, at, JSON.stringify(body), flagged],
    )

  // Activity 1: kept did it once (day 1); the duplicate twice, later (days 2, 3).
  await sub(`${run}-k1-1`, keepId, act(1), 1, day(1), {
    files: [{ name: 'work.png', path: `lessons/${lesson}/activities/${act(1)}/${keepEmail}/work.png` }],
  })
  await sub(`${run}-m1-1`, mergeId, act(1), 1, day(2), {}, true)
  await sub(`${run}-m1-2`, mergeId, act(1), 2, day(3), {
    files: [{ name: 'work.png', path: `lessons/${lesson}/activities/${act(1)}/${mergeEmail}/work.png` }],
  })
  // Activity 2: only the duplicate.
  await sub(`${run}-m2-1`, mergeId, act(2), 1, day(4), { answer: 'x' })
  // Activity 3: duplicate first (day 1, flagged), kept later (day 5).
  await sub(`${run}-m3-1`, mergeId, act(3), 1, day(1), {}, true)
  await sub(`${run}-k3-1`, keepId, act(3), 1, day(5), {})

  // Both uploaded work.png for activity 1; the duplicate's copy is newer.
  await query(
    `insert into stored_files (bucket, scope_path, file_name, stored_path, uploaded_by, created_at, updated_at) values
       ('lessons', $1, 'work.png', $3, $5, $6, $6),
       ('lessons', $2, 'work.png', $4, $7, $8, $8),
       ('lessons', $2, 'notes.txt', $9, $7, $8, $8)`,
    [
      `${lesson}/activities/${act(1)}/${keepEmail}`,
      `${lesson}/activities/${act(1)}/${mergeEmail}`,
      `lessons/${lesson}/activities/${act(1)}/${keepEmail}/work.png`,
      `lessons/${lesson}/activities/${act(1)}/${mergeEmail}/work.png`,
      keepId,
      day(1),
      mergeId,
      day(3),
      `lessons/${lesson}/activities/${act(1)}/${mergeEmail}/notes.txt`,
    ],
  )

  // One per (activity, pupil): both have a request for activity 1.
  await query(
    `insert into submission_resubmit_requests (activity_id, user_id, note) values ($1, $2, 'kept note'), ($1, $3, 'dup note'), ($4, $3, 'dup only')`,
    [act(1), keepId, mergeId, act(2)],
  )

  await query(
    `insert into auth_sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '1 hour')`,
    [mergeId, `hash-${run}`],
  )
}

async function cleanup() {
  const ids = [keepId, mergeId, staffId, otherId]
  await query(`delete from pupil_account_merges where merged_user_id = any($1) or kept_user_id = any($1)`, [ids])
  await query(`delete from submission_resubmit_requests where user_id = any($1)`, [ids])
  await query(`delete from stored_files where scope_path like $1`, [`${lesson}/%`])
  await query(`delete from submissions where user_id = any($1)`, [ids])
  await query(`delete from pupil_sign_in_history where pupil_id = any($1)`, [ids])
  await query(`delete from group_membership where user_id = any($1)`, [ids])
  await query(`delete from groups where group_id = any($1)`, [[groupShared, groupOnlyMerged]])
  await query(`delete from profiles where user_id = any($1)`, [ids])
}

async function main() {
  await setup()
  try {
    // Every foreign key to profiles is either moved or knowingly left.
    const { rows: fks } = await query<{ tbl: string; col: string }>(`
      select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and c.confrelid = 'profiles'::regclass
    `)
    const known = new Set([
      ...MOVED_COLUMNS.map(([t, c]) => `${t}.${c}`),
      ...KEYED_COLUMNS.map(([t, c]) => `${t}.${c}`),
      ...LEFT_COLUMNS.map(([t, c]) => `${t}.${c}`),
    ])
    const unknown = fks.map((fk) => `${fk.tbl}.${fk.col}`).filter((name) => !known.has(name))
    check('every foreign key to profiles is moved or knowingly left', unknown.length === 0, unknown.join(', '))

    // Finding the accounts.
    const found = await searchPupilsForMerge(surname)
    const foundIds = found.map((s) => s.userId).sort()
    check('search finds both pupils and the other pupil', foundIds.join() === [keepId, mergeId, otherId].sort().join(), foundIds.join())
    check('search leaves out staff', !foundIds.includes(staffId))
    const duplicates = await findLikelyDuplicatePupils()
    check(
      'pupils with the same name are suggested together',
      duplicates.some((set) => set.map((s) => s.userId).sort().join() === [keepId, mergeId].sort().join()),
    )

    const [keepSummary, mergeSummary] = await readMergeAccountSummaries([keepId, mergeId])
    check('sign-ins are counted', keepSummary.signInCount === 2 && mergeSummary.signInCount === 5)
    check(
      'the default account to keep has the most sign-ins',
      chooseDefaultKeep(keepSummary, mergeSummary).userId === mergeId,
    )

    // Refusals.
    const refused = async (name: string, input: { keepUserId: string; mergeUserId: string }, message: RegExp) => {
      try {
        await mergePupilAccounts({ ...input, mergedBy: null })
        check(name, false, 'merged')
      } catch (error) {
        check(name, error instanceof MergeRefusedError && message.test(error.message), String(error))
      }
    }
    await refused('the same account twice is refused', { keepUserId: keepId, mergeUserId: keepId }, /two different/)
    await refused('a staff account is refused', { keepUserId: keepId, mergeUserId: staffId }, /Only pupil/)
    await refused('a missing account is refused', { keepUserId: keepId, mergeUserId: `${mergeId}-x` }, /no longer exists/)

    // The admin keeps the account with fewer sign-ins.
    const logged: string[] = []
    const original = { info: console.info, error: console.error, log: console.log, warn: console.warn }
    for (const level of ['info', 'error', 'warn'] as const) {
      console[level] = (...args: unknown[]) => {
        logged.push(JSON.stringify(args))
      }
    }
    let result
    try {
      result = await mergePupilAccounts({ keepUserId: keepId, mergeUserId: mergeId, mergedBy: staffId })
    } finally {
      Object.assign(console, original)
    }
    const logText = logged.join('\n')
    check('the merge is logged', logText.includes('[pupil-merge]'))
    check('the log has no names or emails', !/Ada|Mergetest|example\.test/.test(logText), logText)

    const { rows: subs } = await query<{
      submission_id: string
      activity_id: string
      user_id: string
      attempt_number: number
      is_flagged: boolean
      body: { files?: Array<{ path: string }> } | null
    }>(
      `select submission_id, activity_id, user_id, attempt_number, is_flagged, body
       from submissions where submission_id like $1 order by activity_id, attempt_number`,
      [`${run}-%`],
    )
    check('every submission belongs to the kept account', subs.every((s) => s.user_id === keepId))
    check('the moved count is right', result.counts.submissions === 4, JSON.stringify(result.counts))
    const order = (activity: string) =>
      subs.filter((s) => s.activity_id === activity).map((s) => `${s.attempt_number}:${s.submission_id.replace(`${run}-`, '')}`).join(' ')
    check(
      'shared activity: the account with the more recent work goes last',
      order(act(1)) === '1:k1-1 2:m1-1 3:m1-2',
      order(act(1)),
    )
    check('an activity only the duplicate did keeps its attempt', order(act(2)) === '1:m2-1', order(act(2)))
    check('shared activity with the kept work newer: the kept attempt is latest', order(act(3)) === '1:m3-1 2:k3-1', order(act(3)))
    const flag = (id: string) => subs.find((s) => s.submission_id === `${run}-${id}`)?.is_flagged
    check('a flag on what is no longer the latest attempt is cleared', flag('m3-1') === false)
    check('a flag on an earlier attempt of the same account is cleared too', flag('m1-1') === false)

    // Files.
    const { rows: files } = await query<{ scope_path: string; file_name: string; uploaded_by: string; stored_path: string }>(
      `select scope_path, file_name, uploaded_by, stored_path from stored_files where scope_path like $1 order by file_name`,
      [`${lesson}/%`],
    )
    const keptScope = `${lesson}/activities/${act(1)}/${keepEmail}`
    check('every file is in the kept folder', files.every((f) => f.scope_path === keptScope), JSON.stringify(files))
    check('files are uploaded by the kept account', files.every((f) => f.uploaded_by === keepId))
    const current = files.find((f) => f.file_name === 'work.png')
    const past = files.find((f) => /^work_\d{2}-\d{2}-\d{4}_\d{2}-\d{2}-\d{2}\.png$/.test(f.file_name))
    check('the newer work.png keeps the name', current?.stored_path.includes(mergeEmail) === true, JSON.stringify(current))
    check('the older work.png becomes a past version', past?.stored_path.includes(keepEmail) === true, JSON.stringify(past))
    check('a file with no clash moves as it is', files.some((f) => f.file_name === 'notes.txt'))
    const bodyPath = (id: string) => subs.find((s) => s.submission_id === `${run}-${id}`)?.body?.files?.[0]?.path
    check(
      "the duplicate's submission points at the kept folder",
      bodyPath('m1-2') === `lessons/${keptScope}/work.png`,
      bodyPath('m1-2'),
    )
    check(
      "the kept submission follows its file's new name",
      bodyPath('k1-1') === `lessons/${keptScope}/${past?.file_name}`,
      bodyPath('k1-1'),
    )

    // Other pupil data.
    const { rows: requests } = await query<{ activity_id: string; user_id: string; note: string }>(
      `select activity_id, user_id, note from submission_resubmit_requests where user_id = any($1) order by activity_id`,
      [[keepId, mergeId]],
    )
    check(
      'a keyed row both accounts had keeps the kept one; the rest move',
      requests.map((r) => `${r.user_id === keepId ? 'K' : 'M'}:${r.note}`).join() === 'K:kept note,K:dup only',
      JSON.stringify(requests),
    )
    const [after] = await readMergeAccountSummaries([keepId])
    check('sign-in history moves', after.signInCount === 7)
    check('the kept account joins the duplicate\'s classes', after.groups.join() === [groupOnlyMerged, groupShared].sort().join(), after.groups.join())

    // The duplicate is dormant.
    const [dormant] = await readMergeAccountSummaries([mergeId])
    check('the merged account is inactive', dormant.active === false)
    check('the merged account is in no class', dormant.groups.length === 0)
    check('the merged account is recorded as merged', dormant.mergedInto === keepId)
    const { rows: sessions } = await query(`select 1 from auth_sessions where user_id = $1`, [mergeId])
    check("the merged account's sessions end", sessions.length === 0)
    const { rows: audit } = await query<{ merged_by: string; counts: Record<string, number> }>(
      `select merged_by, counts from pupil_account_merges where merged_user_id = $1`,
      [mergeId],
    )
    check('the merge is recorded with who did it', audit[0]?.merged_by === staffId && audit[0]?.counts.submissions === 4)

    await refused('an account cannot be merged twice', { keepUserId: otherId, mergeUserId: mergeId }, /already been merged/)
    await refused('nothing merges into a merged account', { keepUserId: mergeId, mergeUserId: otherId }, /merged into another/)
  } finally {
    await cleanup()
  }

  console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) failed.`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch(async (error) => {
  console.error(error)
  await cleanup().catch(() => {})
  process.exit(1)
})
