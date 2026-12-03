#!/usr/bin/env bash
# Read-only check that a pupil account merge moved the pupil's work
# (src/lib/pupil-merge/store.ts, migration 155). Changes nothing.
#
#   bash scripts/check-pupil-merge.sh                         list recent merges
#   bash scripts/check-pupil-merge.sh <merged user id>        check one merge
#   bash scripts/check-pupil-merge.sh <merged id> <kept id>   compare two accounts
#                                                             (also before merging)
#
# Prints user ids and counts only, never names or emails. DB_NAME overrides
# the database (default dino).
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"
DB_NAME="${DB_NAME:-dino}"

fail() { printf '\033[31mcheck-pupil-merge: %s\033[0m\n' "$1" >&2; exit 1; }

docker compose ps db --status running -q | grep -q . || fail "the db container is not running"

psql_db() {
  docker compose exec -T db sh -c 'db="$1"; shift; psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$db" "$@"' sh "$DB_NAME" "$@"
}

if [ $# -eq 0 ]; then
  echo "select merged_user_id, kept_user_id, to_char(merged_at, 'DD-MM-YYYY HH24:MI') as merged_at,
               counts->>'submissions' as submissions_moved
        from pupil_account_merges order by merged_at desc limit 20;" | psql_db
  echo "Run again with a merged user id to check one merge."
  exit 0
fi

[ $# -le 2 ] || fail "usage: $0 [<merged user id> [<kept user id>]]"
psql_db -v merged="$1" -v keep="${2:-}" < scripts/check-pupil-merge.sql
