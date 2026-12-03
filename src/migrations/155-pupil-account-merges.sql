-- 155-pupil-account-merges.sql
--
-- Merging duplicate pupil accounts (src/lib/pupil-merge/store.ts, the
-- "Merge pupil accounts" tool on /groups, admin only). One row per merge: the
-- account whose work was moved (merged_user_id, now inactive) and the account
-- that received it (kept_user_id). counts records how many rows of each kind
-- were moved. No names or emails are stored here.
--
-- An account can be merged away once (the unique merged_user_id).
--
-- Account data, not lesson content: no unit-audit trigger.

BEGIN;

CREATE TABLE IF NOT EXISTS pupil_account_merges (
  merge_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merged_user_id text NOT NULL UNIQUE REFERENCES profiles(user_id),
  kept_user_id text NOT NULL REFERENCES profiles(user_id),
  merged_by text REFERENCES profiles(user_id) ON DELETE SET NULL,
  merged_at timestamptz NOT NULL DEFAULT now(),
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  CHECK (merged_user_id <> kept_user_id)
);

CREATE INDEX IF NOT EXISTS pupil_account_merges_kept_idx
  ON pupil_account_merges (kept_user_id);

COMMIT;
