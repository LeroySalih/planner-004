#!/usr/bin/env bash
# Loads database assessments' marking rules from rules files
# (scripts/database-assessments/rules/<slug>.json), running
# scripts/load-database-rules.ts in a throwaway container beside the app.
#
#   bash scripts/load-database-rules.sh scripts/database-assessments/rules/*.json                  dry run
#   bash scripts/load-database-rules.sh scripts/database-assessments/rules/*.json --apply          write the rules
#   bash scripts/load-database-rules.sh scripts/database-assessments/rules/*.json --apply --mode shadow
#   bash scripts/load-database-rules.sh scripts/database-assessments/rules/x.json --activity-id <id> --apply
#
# Each file's activity is the active database assessment titled
# "Hand in <SLUG IN CAPITALS> database and EVIDENCE", unless --activity-id is
# given (one file only). Every label must be a question of the activity, not
# teacher-marked, and its rules' marks must add up to the question's marks, or
# nothing is written for that file.
#
# Options:
#   --apply              write (default: dry run, nothing changes)
#   --mode <m>           then set the activity's rule marking: off, shadow (the
#                        rules run beside the AI and are recorded) or on (the
#                        rules mark a question when they decide every point).
#                        shadow and on are refused while a question the AI
#                        marks has no rules.
#   --activity-id <id>   the activity, instead of finding it by title
#
# Run from the project directory, with the database (db) up. Nothing is
# marked: loading rules or setting the mode never queues marking. Results are
# saved under powerpoint-copy-results/.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"

fail() { printf '\033[31mload-database-rules: %s\033[0m\n' "$1" >&2; exit 1; }

FILES=(); APPLY=""; MODE=""; ACTIVITY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY="--apply" ;;
    --mode) shift; MODE="${1:?--mode needs off, shadow or on}" ;;
    --activity-id) shift; ACTIVITY="${1:?--activity-id needs an id}" ;;
    --*) fail "unknown argument $1" ;;
    *) FILES+=("$1") ;;
  esac
  shift
done
[ ${#FILES[@]} -gt 0 ] || fail "usage: $0 <rules.json>... [--apply] [--mode off|shadow|on] [--activity-id <id>]"
[ -n "$ACTIVITY" ] && [ ${#FILES[@]} -gt 1 ] && fail "--activity-id takes one rules file"
case "$MODE" in ""|off|shadow|on) ;; *) fail "--mode must be off, shadow or on" ;; esac
for file in "${FILES[@]}"; do
  case "$file" in
    scripts/database-assessments/rules/*.json) ;;
    *) fail "rules files must be in scripts/database-assessments/rules/ ($file)" ;;
  esac
  [ -f "$file" ] || fail "no rules file at $file"
done
[ -f .env ] || fail "no .env in $PROJECT_DIR"
docker compose ps db --status running -q | grep -q . || fail "the db container is not running"

if ! docker image inspect dino-deps >/dev/null 2>&1; then
  echo "Building the dino-deps image (once)..."
  docker build -q --target deps -f Dockerfile-dino -t dino-deps . >/dev/null
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/stub/server-only" "$WORK/out"
echo 'module.exports = {}' > "$WORK/stub/server-only/index.js"
echo '{"name":"server-only","main":"index.js"}' > "$WORK/stub/server-only/package.json"
chmod -R a+rX "$WORK" && chmod a+w "$WORK/out"

NETWORK="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$(docker compose ps -q db)" | awk '{print $1}')"

mkdir -p powerpoint-copy-results
STAMP="$(date +%Y%m%d_%H%M%S)"
FAILED=0
for file in "${FILES[@]}"; do
  name="$(basename "$file" .json)"
  echo
  echo "== $name"
  ARGS="$APPLY"
  [ -n "$MODE" ] && ARGS="$ARGS --mode $MODE"
  [ -n "$ACTIVITY" ] && ARGS="$ARGS --activity-id $ACTIVITY"
  # The queue trigger's secret is blanked: loading rules never queues marking.
  if docker run --rm </dev/null --user "$(id -u):$(id -g)" --network "$NETWORK" --env-file .env -e MARKING_QUEUE_SECRET= \
    -v "$PROJECT_DIR/src:/app/src:ro" -v "$PROJECT_DIR/scripts:/app/scripts:ro" \
    -v "$PROJECT_DIR/tsconfig.json:/app/tsconfig.json:ro" \
    -v "$WORK/stub:/stub:ro" -v "$WORK/out:/out" \
    -e RULES="$file" -e OUT="/out/$name.json" -e ARGS="$ARGS" \
    dino-deps sh -c '
      set -e
      export DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/dino?sslmode=disable"
      export NODE_PATH=/stub HOME=/tmp
      cd /app
      exec npx -y tsx scripts/load-database-rules.ts --rules "$RULES" $ARGS --out "$OUT"
    ' 2> >(grep -v '^npm notice' >&2); then
    :
  else
    FAILED=1
    echo "  (see the problems above)"
  fi
  [ -f "$WORK/out/$name.json" ] && cp "$WORK/out/$name.json" "powerpoint-copy-results/rules-$name-$STAMP${APPLY:+-apply}.json"
done

echo
if [ -n "$APPLY" ]; then echo "Applied."; else echo "Dry run: nothing changed. Re-run with --apply to do it."; fi
exit "$FAILED"
