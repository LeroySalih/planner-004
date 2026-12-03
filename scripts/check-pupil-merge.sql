-- Read-only check of a pupil account merge (scripts/check-pupil-merge.sh).
-- Variables: merged (the merged-away user id), keep (the kept user id; empty
-- to take it from pupil_account_merges). Prints user ids and counts only:
-- never a name or an email (emails are used only to find upload folders).

\pset footer off
\set ON_ERROR_STOP 1

select coalesce(nullif(:'keep', ''), (select kept_user_id from pupil_account_merges where merged_user_id = :'merged')) as keep_id
\gset

\if :{?keep_id}
\else
\echo 'No merge recorded for that account and no kept account given.'
\quit
\endif

\echo
\echo '== Merge record'
select merge_id, merged_user_id, kept_user_id, merged_by, to_char(merged_at, 'DD-MM-YYYY HH24:MI') as merged_at, counts
from pupil_account_merges
where merged_user_id = :'merged';

\echo
\echo '== Per account'
with ids(role, user_id) as (values ('kept', :'keep_id'), ('merged', :'merged'))
select ids.role,
       ids.user_id,
       p.active,
       (select count(*) from group_membership g where g.user_id = ids.user_id) as classes,
       (select count(*) from pupil_sign_in_history h where h.pupil_id = ids.user_id) as sign_ins,
       (select count(*) from submissions s where s.user_id = ids.user_id) as submissions,
       (select count(distinct s.activity_id) from submissions s where s.user_id = ids.user_id) as activities,
       (select count(*) from submission_sc_marks m join submissions s on s.submission_id = m.submission_id
         where s.user_id = ids.user_id) as criterion_marks,
       (select count(*) from submission_question_criterion_marks m join submissions s on s.submission_id = m.submission_id
         where s.user_id = ids.user_id) as question_marks,
       (select count(*) from stored_files f
         where f.bucket = 'lessons'
           and f.scope_path ~ '^(lessons/)?[^/]+/activities/[^/]+/[^/]+$'
           and regexp_replace(f.scope_path, '^.*/', '') in (ids.user_id, coalesce(nullif(trim(p.email), ''), ids.user_id))
       ) as uploaded_files,
       (select count(*) from practical_submission_files f where f.pupil_id = ids.user_id) as practical_files,
       (select count(*) from auth_sessions a where a.user_id = ids.user_id) as sessions
from ids
left join profiles p on p.user_id = ids.user_id
order by ids.role;

\echo
\echo '== Pupil data still on the merged account (expect none)'
with leftovers(tbl, n) as (
  select 'submissions', count(*) from submissions where user_id = :'merged'
  union all select 'activity_submission_events', count(*) from activity_submission_events where pupil_id = :'merged'
  union all select 'assessment_pupil_feedback', count(*) from assessment_pupil_feedback where pupil_id = :'merged'
  union all select 'assessment_pupil_files', count(*) from assessment_pupil_files where pupil_id = :'merged'
  union all select 'assessment_question_marks', count(*) from assessment_question_marks where pupil_id = :'merged'
  union all select 'assessment_scripts', count(*) from assessment_scripts where pupil_id = :'merged'
  union all select 'feedback', count(*) from feedback where user_id = :'merged'
  union all select 'flashcard_sessions', count(*) from flashcard_sessions where pupil_id = :'merged'
  union all select 'group_membership', count(*) from group_membership where user_id = :'merged'
  union all select 'intervention_assignments', count(*) from intervention_assignments where pupil_id = :'merged'
  union all select 'lesson_understanding', count(*) from lesson_understanding where pupil_id = :'merged'
  union all select 'practical_submission_files', count(*) from practical_submission_files where pupil_id = :'merged' or uploaded_by = :'merged'
  union all select 'pupil_activity_feedback', count(*) from pupil_activity_feedback where pupil_id = :'merged'
  union all select 'pupil_sign_in_history', count(*) from pupil_sign_in_history where pupil_id = :'merged'
  union all select 'revisions', count(*) from revisions where pupil_id = :'merged'
  union all select 'safety_logs', count(*) from safety_logs where user_id = :'merged'
  union all select 'short_text_feedback_events', count(*) from short_text_feedback_events where pupil_id = :'merged'
  union all select 'stored_files (uploaded_by)', count(*) from stored_files where uploaded_by = :'merged'
  union all select 'submission_comments', count(*) from submission_comments where user_id = :'merged'
  union all select 'submission_question_flags', count(*) from submission_question_flags where pupil_id = :'merged'
  union all select 'submission_resubmit_requests', count(*) from submission_resubmit_requests where user_id = :'merged'
  union all select 'weekly_plan_questions', count(*) from weekly_plan_questions where user_id = :'merged'
  union all select 'weekly_plan_replies', count(*) from weekly_plan_replies where user_id = :'merged'
)
select tbl as "table", n as rows_left from leftovers where n > 0
union all
select '(none)', 0 where not exists (select 1 from leftovers where n > 0);

\echo
\echo '== Checks'
with merged_profile as (select active, email from profiles where user_id = :'merged'),
     latest_dupes as (
       select count(*) as n from (
         select activity_id, attempt_number from submissions where user_id = :'keep_id'
         group by activity_id, attempt_number having count(*) > 1) d),
     open_flags_on_old as (
       select count(*) as n
       from submission_question_flags f
       join submissions s on s.submission_id = f.submission_id
       where s.user_id = :'keep_id' and f.withdrawn_at is null and f.resolved_at is null
         and s.submission_id <> (
           select s2.submission_id from submissions s2
           where s2.user_id = s.user_id and s2.activity_id = s.activity_id
           order by s2.attempt_number desc, s2.submitted_at desc nulls last, s2.submission_id desc
           limit 1)),
     folder_left as (
       select count(*) as n from stored_files f, merged_profile p
       where f.bucket = 'lessons'
         and f.scope_path ~ '^(lessons/)?[^/]+/activities/[^/]+/[^/]+$'
         and regexp_replace(f.scope_path, '^.*/', '') in (:'merged', coalesce(nullif(trim(p.email), ''), :'merged'))
         and regexp_replace(f.scope_path, '^.*/', '') <> coalesce(
               (select nullif(trim(email), '') from profiles where user_id = :'keep_id'), :'keep_id'))
select check_name, case when ok then 'PASS' else 'FAIL' end as result, detail
from (
  select 1 as n, 'merge is recorded' as check_name,
         exists (select 1 from pupil_account_merges where merged_user_id = :'merged' and kept_user_id = :'keep_id') as ok,
         '' as detail
  union all
  select 2, 'merged account is inactive', coalesce((select not active from merged_profile), false), ''
  union all
  select 3, 'kept account is active', coalesce((select active from profiles where user_id = :'keep_id'), false), ''
  union all
  select 4, 'merged account has no submissions left',
         not exists (select 1 from submissions where user_id = :'merged'), ''
  union all
  select 5, 'no uploads left in the merged folder', (select n from folder_left) = 0,
         (select n from folder_left)::text || ' file(s)'
  union all
  select 6, 'kept attempts are numbered once per activity', (select n from latest_dupes) = 0, ''
  union all
  select 7, 'no open flags on earlier attempts', (select n from open_flags_on_old) = 0,
         (select n from open_flags_on_old)::text || ' flag(s)'
  union all
  select 8, 'merged account has no sessions',
         not exists (select 1 from auth_sessions where user_id = :'merged'), ''
) c
order by n;
