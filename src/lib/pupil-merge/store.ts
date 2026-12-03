import type { PoolClient } from "pg"

import { query, withDbClient } from "@/lib/db"

// Merging duplicate pupil accounts (migration 155). An admin picks the account
// to keep; everything the other account did (submissions and their marks,
// files, feedback, flags, sign-in history, classes …) moves to the kept
// account, and the other account is made inactive (migration 139), so it can
// no longer sign in. One transaction: it all moves or nothing does.
//
// Logs carry user ids and counts only, never a pupil's name or email.

export const STAFF_ROLES = ["teacher", "admin", "technician"] as const

/** Pupil data that moves with a plain update: [table, column]. */
export const MOVED_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["activity_submission_events", "pupil_id"],
  ["assessment_pupil_files", "pupil_id"],
  ["assessment_scripts", "pupil_id"],
  ["flashcard_sessions", "pupil_id"],
  ["intervention_assignments", "pupil_id"],
  ["lesson_understanding", "pupil_id"],
  ["mcp_upload_links", "pupil_id"],
  ["practical_submission_files", "pupil_id"],
  ["practical_submission_files", "uploaded_by"],
  ["pupil_activity_feedback", "pupil_id"],
  ["pupil_sign_in_history", "pupil_id"],
  ["revisions", "pupil_id"],
  ["safety_logs", "user_id"],
  ["short_text_feedback_events", "pupil_id"],
  ["stored_files", "uploaded_by"],
  ["submission_comments", "user_id"],
  ["submission_question_flags", "pupil_id"],
  ["weekly_plan_questions", "user_id"],
  ["weekly_plan_replies", "user_id"],
]

/**
 * Pupil data with one row per pupil and key: [table, column, key columns].
 * Where both accounts have a row for the same key, the kept account's row
 * stays and the other is deleted.
 */
export const KEYED_COLUMNS: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ["feedback", "user_id", ["lesson_id", "success_criteria_id"]],
  ["assessment_question_marks", "pupil_id", ["question_id"]],
  ["assessment_pupil_feedback", "pupil_id", ["assessment_id"]],
  ["submission_resubmit_requests", "user_id", ["activity_id"]],
]

/**
 * Columns that point at an account but stay with the merged account: the
 * account itself (roles, sign-in attempts, audit trails), or things only staff
 * do. Sessions, OAuth tokens and reset links are deleted. Listed so the test
 * can check every foreign key to profiles is accounted for.
 */
export const LEFT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["auth_sessions", "user_id"],
  ["backup_requests", "requested_by"],
  ["intervention_assignments", "deactivated_by"],
  ["intervention_assignments", "set_by"],
  ["mcp_audit_log", "user_id"],
  ["mcp_download_links", "user_id"],
  ["mcp_upload_links", "user_id"],
  ["oauth_api_keys", "created_by"],
  ["oauth_authorization_codes", "user_id"],
  ["oauth_client_audit_log", "user_id"],
  ["oauth_tokens", "user_id"],
  ["password_reset_tokens", "user_id"],
  ["planner_assignments", "created_by"],
  ["pupil_account_merges", "kept_user_id"],
  ["pupil_account_merges", "merged_by"],
  ["pupil_account_merges", "merged_user_id"],
  ["pupil_activity_feedback", "created_by"],
  ["sign_in_attempts", "user_id"],
  ["sse_events", "emitted_by"],
  ["teacher_subjects", "user_id"],
  ["timetable_slot_groups", "teacher_id"],
  ["unit_audits", "audited_by"],
  ["user_roles", "user_id"],
  ["weekly_plan_notes", "created_by"],
  ["year_group_levels", "updated_by"],
]

export class MergeRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MergeRefusedError"
  }
}

export type MergeAccountSummary = {
  userId: string
  firstName: string | null
  lastName: string | null
  email: string | null
  active: boolean
  isStaff: boolean
  mergedInto: string | null
  groups: string[]
  signInCount: number
  lastSignInAt: string | null
  submissionCount: number
}

export type MergeCounts = Record<string, number>

export type MergeResult = {
  mergeId: string
  keptUserId: string
  mergedUserId: string
  counts: MergeCounts
}

type Queryable = Pick<PoolClient, "query">

const SUMMARY_SQL = `
  select p.user_id,
         p.first_name,
         p.last_name,
         p.email,
         p.active,
         (p.is_teacher is true or exists (
            select 1 from user_roles r where r.user_id = p.user_id and r.role_id = any($2::text[])
         )) as is_staff,
         (select m.kept_user_id from pupil_account_merges m where m.merged_user_id = p.user_id) as merged_into,
         coalesce((select array_agg(gm.group_id order by gm.group_id)
                     from (select distinct group_id from group_membership where user_id = p.user_id) gm), '{}') as groups,
         (select count(*)::int from pupil_sign_in_history h where h.pupil_id = p.user_id) as sign_in_count,
         (select max(h.signed_in_at) from pupil_sign_in_history h where h.pupil_id = p.user_id) as last_sign_in_at,
         (select count(*)::int from submissions s where s.user_id = p.user_id) as submission_count
  from profiles p
  where p.user_id = any($1::text[])
`

type SummaryRow = {
  user_id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  active: boolean
  is_staff: boolean
  merged_into: string | null
  groups: string[]
  sign_in_count: number
  last_sign_in_at: Date | string | null
  submission_count: number
}

function toSummary(row: SummaryRow): MergeAccountSummary {
  const last = row.last_sign_in_at
  return {
    userId: row.user_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    active: row.active,
    isStaff: row.is_staff,
    mergedInto: row.merged_into,
    groups: row.groups ?? [],
    signInCount: Number(row.sign_in_count ?? 0),
    lastSignInAt: last ? new Date(last).toISOString() : null,
    submissionCount: Number(row.submission_count ?? 0),
  }
}

export async function readMergeAccountSummaries(
  userIds: string[],
  db: Queryable | null = null,
): Promise<MergeAccountSummary[]> {
  if (userIds.length === 0) return []
  const params = [userIds, [...STAFF_ROLES]]
  const { rows } = db ? await db.query<SummaryRow>(SUMMARY_SQL, params) : await query<SummaryRow>(SUMMARY_SQL, params)
  const byId = new Map(rows.map((row) => [row.user_id, toSummary(row)]))
  return userIds.map((id) => byId.get(id)).filter((s): s is MergeAccountSummary => Boolean(s))
}

const NOT_STAFF_SQL = `
  p.is_teacher is not true
  and not exists (select 1 from user_roles r where r.user_id = p.user_id and r.role_id = any($1::text[]))
`

/** Active pupils whose name or email contains the term (at most 20). */
export async function searchPupilsForMerge(term: string): Promise<MergeAccountSummary[]> {
  const trimmed = term.trim()
  if (trimmed.length < 2) return []
  const pattern = `%${trimmed.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const { rows } = await query<{ user_id: string }>(
    `
      select p.user_id
      from profiles p
      where p.active
        and ${NOT_STAFF_SQL}
        and (
          concat_ws(' ', p.first_name, p.last_name) ilike $2
          or p.email ilike $2
          or p.user_id = $3
        )
      order by lower(p.last_name) nulls last, lower(p.first_name) nulls last, p.user_id
      limit 20
    `,
    [[...STAFF_ROLES], pattern, trimmed],
  )
  return readMergeAccountSummaries(rows.map((row) => row.user_id))
}

/** Active pupils who share a first and last name with another (at most 50 names). */
export async function findLikelyDuplicatePupils(): Promise<MergeAccountSummary[][]> {
  const { rows } = await query<{ user_ids: string[] }>(
    `
      select array_agg(p.user_id order by p.user_id) as user_ids
      from profiles p
      where p.active
        and ${NOT_STAFF_SQL}
        and nullif(trim(p.first_name), '') is not null
        and nullif(trim(p.last_name), '') is not null
      group by lower(trim(p.first_name)), lower(trim(p.last_name))
      having count(*) > 1
      order by min(lower(trim(p.last_name))), min(lower(trim(p.first_name)))
      limit 50
    `,
    [[...STAFF_ROLES]],
  )
  const summaries = await readMergeAccountSummaries(rows.flatMap((row) => row.user_ids))
  const byId = new Map(summaries.map((s) => [s.userId, s]))
  return rows.map((row) => row.user_ids.map((id) => byId.get(id)).filter((s): s is MergeAccountSummary => Boolean(s)))
}

/**
 * The account to keep unless the admin chooses otherwise: the one with the
 * most sign-ins, then the most recent sign-in, then the most submissions.
 */
export function chooseDefaultKeep(a: MergeAccountSummary, b: MergeAccountSummary): MergeAccountSummary {
  if (a.signInCount !== b.signInCount) return a.signInCount > b.signInCount ? a : b
  const aLast = a.lastSignInAt ? Date.parse(a.lastSignInAt) : 0
  const bLast = b.lastSignInAt ? Date.parse(b.lastSignInAt) : 0
  if (aLast !== bLast) return aLast > bLast ? a : b
  if (a.submissionCount !== b.submissionCount) return a.submissionCount > b.submissionCount ? a : b
  return a
}

/** Why these two accounts cannot be merged, or null when they can. */
export function mergeRefusal(keep: MergeAccountSummary | undefined, merge: MergeAccountSummary | undefined): string | null {
  if (!keep || !merge) return "One of the accounts no longer exists."
  if (keep.userId === merge.userId) return "Choose two different accounts."
  if (keep.isStaff || merge.isStaff) return "Only pupil accounts can be merged."
  if (merge.mergedInto) return "The account to merge has already been merged into another account."
  if (keep.mergedInto) return "The account to keep has been merged into another account."
  if (!keep.active) return "The account to keep is inactive."
  if (!merge.active) return "The account to merge is inactive."
  return null
}

// A replaced file's name, as uploadFile stamps it (src/lib/storage/file-versions.ts).
// `nudge` moves the stamp on by seconds when that name is taken too.
function stampedName(fileName: string, at: Date, nudge: number) {
  const when = new Date(at.getTime() + nudge * 1000)
  const pad = (value: number) => value.toString().padStart(2, "0")
  const stamp = `${pad(when.getUTCDate())}-${pad(when.getUTCMonth() + 1)}-${when.getUTCFullYear()}_${pad(
    when.getUTCHours(),
  )}-${pad(when.getUTCMinutes())}-${pad(when.getUTCSeconds())}`
  const dot = fileName.lastIndexOf(".")
  return dot > 0 ? `${fileName.slice(0, dot)}_${stamp}${fileName.slice(dot)}` : `${fileName}_${stamp}`
}

function storageKey(summary: { userId: string; email: string | null }) {
  const email = summary.email?.trim()
  return email && email.length > 0 ? email : summary.userId
}

type StoredFileRow = { id: string; scope_path: string; file_name: string; updated_at: Date }

/**
 * A pupil's uploads sit in `<lesson>/activities/<activity>/<storage key>`
 * (lessons bucket), where the storage key is their email, or their user id
 * when they have none. The files stay where they are on disk; only the rows
 * move to the kept account's folder. Where both accounts have a file of the
 * same name in the same activity, the older one becomes a past version.
 */
async function moveStoredFiles(
  client: Queryable,
  keep: MergeAccountSummary,
  merge: MergeAccountSummary,
  counts: MergeCounts,
) {
  const keptKey = storageKey(keep)
  const mergedKeys = [...new Set([storageKey(merge), merge.userId])].filter((key) => key !== keptKey)
  if (mergedKeys.length === 0) return

  const { rows } = await client.query<StoredFileRow>(
    `
      select id, scope_path, file_name, updated_at
      from stored_files
      where bucket = 'lessons'
        and scope_path ~ '^(lessons/)?[^/]+/activities/[^/]+/[^/]+$'
        and regexp_replace(scope_path, '^.*/', '') = any($1::text[])
      for update
    `,
    [mergedKeys],
  )

  // Paths that changed, so submission bodies that name them can follow.
  const renamed: Array<{ userId: string; from: string; to: string }> = []
  let moved = 0

  for (const row of rows) {
    const targetScope = row.scope_path.replace(/[^/]+$/, keptKey)
    const { rows: clashes } = await client.query<StoredFileRow>(
      `select id, scope_path, file_name, updated_at from stored_files
        where bucket = 'lessons' and scope_path = $1 and file_name = $2 for update`,
      [targetScope, row.file_name],
    )
    let movedName = row.file_name
    const clash = clashes[0]
    if (clash) {
      // The newer copy keeps the name; the older becomes a past version.
      const older = new Date(clash.updated_at) <= new Date(row.updated_at) ? clash : row
      let attempt = 0
      let name = stampedName(older.file_name, new Date(older.updated_at), attempt)
      for (;;) {
        const { rowCount } = await client.query(
          `select 1 from stored_files where bucket = 'lessons' and scope_path = $1 and file_name = $2`,
          [targetScope, name],
        )
        if (!rowCount) break
        attempt += 1
        name = stampedName(older.file_name, new Date(older.updated_at), attempt)
      }
      if (older === clash) {
        await client.query(`update stored_files set file_name = $2 where id = $1`, [clash.id, name])
        renamed.push({ userId: keep.userId, from: `${targetScope}/${clash.file_name}`, to: `${targetScope}/${name}` })
      } else {
        movedName = name
      }
      counts.file_name_clashes = (counts.file_name_clashes ?? 0) + 1
    }
    await client.query(`update stored_files set scope_path = $2, file_name = $3 where id = $1`, [
      row.id,
      targetScope,
      movedName,
    ])
    if (movedName !== row.file_name) {
      renamed.push({ userId: merge.userId, from: `${targetScope}/${row.file_name}`, to: `${targetScope}/${movedName}` })
    }
    moved += 1
  }
  counts.stored_files_moved = moved

  // Submission bodies record where their files are. Point the merged account's
  // at the kept folder, then follow each account's renamed files.
  for (const key of mergedKeys) {
    await client.query(
      `update submissions set body = replace(body::text, $2, $3)::json
        where user_id = $1 and body is not null and strpos(body::text, $2) > 0`,
      [merge.userId, `/${key}/`, `/${keptKey}/`],
    )
  }
  for (const { userId, from, to } of renamed) {
    await client.query(
      `update submissions set body = replace(body::text, $2, $3)::json
        where user_id = $1 and body is not null and strpos(body::text, $2) > 0`,
      [userId, `${from}"`, `${to}"`],
    )
  }
}

/**
 * Both accounts may have attempts at the same activity. They are numbered as
 * one run: the account whose latest attempt is older goes first, each
 * account's own order kept, so the most recent work becomes the latest attempt
 * (the one that scores). Flags on what is no longer the latest attempt are
 * closed, as a new attempt closes them.
 */
async function moveSubmissions(client: Queryable, keepId: string, mergeId: string, counts: MergeCounts) {
  const { rows: shared } = await client.query<{ activity_id: string }>(
    `
      select activity_id from submissions where user_id = $1
      intersect
      select activity_id from submissions where user_id = $2
    `,
    [keepId, mergeId],
  )
  const sharedActivities = shared.map((row) => row.activity_id)
  counts.submissions = Number(
    (await client.query<{ n: number }>(`select count(*)::int as n from submissions where user_id = $1`, [mergeId]))
      .rows[0]?.n ?? 0,
  )
  if (sharedActivities.length > 0) counts.shared_activities = sharedActivities.length

  if (sharedActivities.length > 0) {
    // Negative numbers first, so the unique (activity, user, attempt) index
    // never sees two rows with the same number mid-update.
    await client.query(
      `
        with latest as (
          select activity_id, user_id, max(submitted_at) as latest_at
          from submissions
          where user_id in ($1, $2) and activity_id = any($3::text[])
          group by activity_id, user_id
        ), ordered as (
          select s.replication_pk,
                 row_number() over (
                   partition by s.activity_id
                   order by l.latest_at asc nulls first,
                            (s.user_id = $1) asc,
                            s.attempt_number asc,
                            s.submitted_at asc nulls first,
                            s.replication_pk asc
                 ) as n
          from submissions s
          join latest l on l.activity_id = s.activity_id and l.user_id = s.user_id
          where s.user_id in ($1, $2) and s.activity_id = any($3::text[])
        )
        update submissions s
           set attempt_number = -ordered.n, user_id = $1
          from ordered
         where s.replication_pk = ordered.replication_pk
      `,
      [keepId, mergeId, sharedActivities],
    )
    await client.query(
      `update submissions set attempt_number = -attempt_number
        where user_id = $1 and activity_id = any($2::text[]) and attempt_number < 0`,
      [keepId, sharedActivities],
    )
  }

  await client.query(`update submissions set user_id = $1 where user_id = $2`, [keepId, mergeId])

  if (sharedActivities.length > 0) {
    const latest = `
      select distinct on (activity_id) submission_id
      from submissions
      where user_id = $1 and activity_id = any($2::text[])
      order by activity_id, attempt_number desc, submitted_at desc nulls last, submission_id desc
    `
    await client.query(
      `update submissions s set is_flagged = false
        where s.user_id = $1 and s.activity_id = any($2::text[]) and s.is_flagged
          and s.submission_id not in (${latest})`,
      [keepId, sharedActivities],
    )
    await client.query(
      `update submission_question_flags f
          set withdrawn_at = timezone('utc', now())
         from submissions s
        where f.submission_id = s.submission_id
          and s.user_id = $1 and s.activity_id = any($2::text[])
          and s.submission_id not in (${latest})
          and f.withdrawn_at is null and f.resolved_at is null`,
      [keepId, sharedActivities],
    )
  }
}

async function lockProfiles(client: Queryable, ids: string[]) {
  await client.query(`select user_id from profiles where user_id = any($1::text[]) order by user_id for update`, [ids])
}

export async function mergePupilAccounts(input: {
  keepUserId: string
  mergeUserId: string
  mergedBy: string | null
}): Promise<MergeResult> {
  const { keepUserId, mergeUserId, mergedBy } = input
  if (keepUserId === mergeUserId) throw new MergeRefusedError("Choose two different accounts.")

  const result = await withDbClient(async (client) => {
    await client.query("begin")
    try {
      await lockProfiles(client, [keepUserId, mergeUserId])
      const summaries = await readMergeAccountSummaries([keepUserId, mergeUserId], client)
      const keep = summaries.find((s) => s.userId === keepUserId)
      const merge = summaries.find((s) => s.userId === mergeUserId)
      const refusal = mergeRefusal(keep, merge)
      if (refusal || !keep || !merge) throw new MergeRefusedError(refusal ?? "One of the accounts no longer exists.")

      const counts: MergeCounts = {}

      await moveStoredFiles(client, keep, merge, counts)

      await moveSubmissions(client, keepUserId, mergeUserId, counts)

      for (const [table, column, keys] of KEYED_COLUMNS) {
        const match = keys.map((key) => `k.${key} is not distinct from m.${key}`).join(" and ")
        const { rowCount: dropped } = await client.query(
          `delete from ${table} m where m.${column} = $2
             and exists (select 1 from ${table} k where k.${column} = $1 and ${match})`,
          [keepUserId, mergeUserId],
        )
        const { rowCount: moved } = await client.query(`update ${table} set ${column} = $1 where ${column} = $2`, [
          keepUserId,
          mergeUserId,
        ])
        if (moved) counts[table] = moved
        if (dropped) counts[`${table}_kept_existing`] = dropped
      }

      for (const [table, column] of MOVED_COLUMNS) {
        const { rowCount } = await client.query(`update ${table} set ${column} = $1 where ${column} = $2`, [
          keepUserId,
          mergeUserId,
        ])
        if (rowCount) counts[`${table}.${column}`] = rowCount
      }

      const { rowCount: groupsAdded } = await client.query(
        `insert into group_membership (group_id, user_id)
         select distinct gm.group_id, $1::text from group_membership gm
          where gm.user_id = $2
            and not exists (select 1 from group_membership k where k.user_id = $1 and k.group_id = gm.group_id)`,
        [keepUserId, mergeUserId],
      )
      await client.query(`delete from group_membership where user_id = $1`, [mergeUserId])
      if (groupsAdded) counts.groups_joined = groupsAdded

      // The merged account goes dormant: no sign-in, no sessions, no tokens.
      await client.query(`update profiles set active = false where user_id = $1`, [mergeUserId])
      await client.query(`delete from auth_sessions where user_id = $1`, [mergeUserId])
      await client.query(`delete from password_reset_tokens where user_id = $1`, [mergeUserId])
      await client.query(`delete from oauth_tokens where user_id = $1`, [mergeUserId])
      await client.query(`delete from oauth_authorization_codes where user_id = $1`, [mergeUserId])

      const { rows } = await client.query<{ merge_id: string }>(
        `insert into pupil_account_merges (merged_user_id, kept_user_id, merged_by, counts)
         values ($1, $2, $3, $4::jsonb) returning merge_id`,
        [mergeUserId, keepUserId, mergedBy, JSON.stringify(counts)],
      )

      await client.query("commit")
      return { mergeId: rows[0].merge_id, keptUserId: keepUserId, mergedUserId: mergeUserId, counts }
    } catch (error) {
      await client.query("rollback").catch(() => {})
      throw error
    }
  })

  console.info("[pupil-merge] merged accounts", {
    mergeId: result.mergeId,
    keptUserId: result.keptUserId,
    mergedUserId: result.mergedUserId,
    counts: result.counts,
  })
  return result
}
