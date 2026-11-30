#!/usr/bin/env bash
# Rehearses emptying the duplicate image bytes in `image.content`, on a throwaway database.
#
# It rebuilds the state production is in, then runs the same steps an operator runs there:
#   1. collect with IMAGE_BYTES_IN_DATABASE=true  (rows carry bytes in the database AND a file)
#   2. collect with IMAGE_BYTES_IN_DATABASE=false (rows carry only a file), as production does now
#   3. images verify --rehash
#   4. images clear-database-copies (dry run, then --no-dry-run)
#   5. VACUUM image (plain, not FULL)
#   6. images verify --rehash, a second clear (must find nothing), a collection after the clear
#      (must write no bytes to the database), and the refusal when the setting is on
# Before and after, it downloads every stored image through a running server and checks that the
# answers are byte for byte the same, and that no row lost its digest or length.
#
# Nothing here touches the development database: it starts its own postgres:16 container on its
# own port, with its data in memory, and its own image store directory. Both are removed at the end.
#
# Usage, from packages/server:
#   scripts/rehearse-clear-database-copies.sh [providers-with-bytes] [providers-without-bytes]
# Defaults: "gibs,countries" (read from disk) and "honeyswap" (one remote token list).
set -euo pipefail

readonly PROVIDERS_WITH_BYTES="${1:-gibs,countries}"
readonly PROVIDERS_WITHOUT_BYTES="${2:-honeyswap}"
readonly CONTAINER=gib-rehearsal-postgres
readonly DATABASE_PORT=5899
readonly SERVER_PORT=3899
readonly WORK_DIRECTORY="$(mktemp -d "${TMPDIR:-/tmp}/gib-rehearsal.XXXXXX")"
readonly SERVER_DIRECTORY="$(cd "$(dirname "$0")/.." && pwd)"

export DATABASE_URL="postgres://gibassets:password@localhost:${DATABASE_PORT}/gibassets"
export IMAGE_STORE_DIR="$WORK_DIRECTORY/image-store"
export IMAGE_STORE=local
export REFRESH_SUBMODULES=false

server_pid=''
cleanup() {
  if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; fi
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIRECTORY"
}
trap cleanup EXIT

step() { printf '\n=== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }
sql() { docker exec -i "$CONTAINER" psql -U gibassets -d gibassets -v ON_ERROR_STOP=1 -At "$@"; }
run_node() { (cd "$SERVER_DIRECTORY" && node --import ./src/bin/register-hooks.ts "$@"); }
images() { run_node ./src/bin/images.ts "$@"; }
collect() { run_node ./src/bin/collect.ts --providers "$1" --logger raw >"$WORK_DIRECTORY/collect-$2.log" 2>&1 || {
  tail -40 "$WORK_DIRECTORY/collect-$2.log"; fail "collection $2"; }; }

# Counts of where the bytes are, one line, so two states can be compared at a glance.
storage_counts() {
  sql -F ' ' -c "SELECT
    'rows=' || count(*),
    'with_file=' || count(*) FILTER (WHERE content_sha256 IS NOT NULL),
    'link_only=' || count(*) FILTER (WHERE content_sha256 IS NULL AND byte_size = 0),
    'bytes_in_database=' || count(*) FILTER (WHERE content IS NOT NULL AND octet_length(content) > 0),
    'database_bytes=' || coalesce(sum(octet_length(content)), 0),
    'table_on_disk=' || pg_size_pretty(pg_total_relation_size('image'))
  FROM image"
}

# One fingerprint of every row's identity, digest and length. It must not change.
row_fingerprint() {
  sql -c "SELECT md5(string_agg(image_hash || ':' || coalesce(content_sha256, '-') || ':' || coalesce(byte_size::text, '-'), ',' ORDER BY image_hash)) FROM image"
}

# Downloads every image that has a file through the server and records a hash of each answer.
served_hashes() {
  local output="$1"
  : >"$output"
  sql -c "SELECT image_hash FROM image WHERE content_sha256 IS NOT NULL ORDER BY image_hash" | while read -r image_hash; do
    local body_hash
    body_hash=$(curl -sf "http://localhost:${SERVER_PORT}/image/direct/${image_hash}" | shasum -a 256 | cut -d' ' -f1) ||
      fail "the server did not answer for ${image_hash}"
    printf '%s %s\n' "$image_hash" "$body_hash" >>"$output"
  done
}

start_server() {
  (cd "$SERVER_DIRECTORY" && PORT=$SERVER_PORT IMAGE_BYTES_IN_DATABASE=false \
    exec node --import ./src/bin/register-hooks.ts ./src/bin/server.ts >"$WORK_DIRECTORY/server.log" 2>&1) &
  server_pid=$!
  for _ in $(seq 1 60); do
    curl -sf "http://localhost:${SERVER_PORT}/networks" >/dev/null 2>&1 && return 0
    sleep 1
  done
  tail -40 "$WORK_DIRECTORY/server.log"
  fail "the server did not start"
}

stop_server() { kill "$server_pid"; wait "$server_pid" 2>/dev/null || true; server_pid=''; }

step "Start a throwaway postgres:16 on port ${DATABASE_PORT}"
docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" -p "${DATABASE_PORT}:5432" --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=gibassets -e POSTGRES_PASSWORD=password -e POSTGRES_DB=gibassets postgres:16 >/dev/null
for _ in $(seq 1 60); do docker exec "$CONTAINER" pg_isready -U gibassets -q 2>/dev/null && break; sleep 1; done
sleep 2

step "1. Collect ${PROVIDERS_WITH_BYTES} with bytes in the database (the old setting)"
IMAGE_BYTES_IN_DATABASE=true collect "$PROVIDERS_WITH_BYTES" with-bytes
storage_counts

step "2. Collect ${PROVIDERS_WITHOUT_BYTES} with bytes only in the store (the setting production runs now)"
IMAGE_BYTES_IN_DATABASE=false collect "$PROVIDERS_WITHOUT_BYTES" without-bytes
storage_counts
rows_with_database_copy=$(sql -c "SELECT count(*) FROM image WHERE content IS NOT NULL AND octet_length(content) > 0")
rows_with_file_only=$(sql -c "SELECT count(*) FROM image WHERE content IS NULL AND content_sha256 IS NOT NULL")
[[ "$rows_with_database_copy" -gt 0 ]] || fail "phase 1 left no database copies, so there is nothing to rehearse"
[[ "$rows_with_file_only" -gt 0 ]] || fail "phase 2 wrote no store-only rows, so the mixed state was not reproduced"
echo "mixed state reproduced: ${rows_with_database_copy} rows with a database copy, ${rows_with_file_only} with a file only"

step "Record what the server answers before"
fingerprint_before=$(row_fingerprint)
start_server
served_hashes "$WORK_DIRECTORY/served-before.txt"
stop_server
echo "$(wc -l <"$WORK_DIRECTORY/served-before.txt" | tr -d ' ') images served and hashed"

step "3. images verify --rehash"
IMAGE_BYTES_IN_DATABASE=false images verify --rehash

step "4a. images clear-database-copies (dry run): must change nothing"
IMAGE_BYTES_IN_DATABASE=false images clear-database-copies
[[ "$(row_fingerprint)" == "$fingerprint_before" ]] || fail "the dry run changed a row's digest or length"
[[ "$(sql -c "SELECT count(*) FROM image WHERE content IS NOT NULL AND octet_length(content) > 0")" == "$rows_with_database_copy" ]] ||
  fail "the dry run emptied rows"
storage_counts

step "4b. images clear-database-copies --no-dry-run --batch-size 7"
IMAGE_BYTES_IN_DATABASE=false images clear-database-copies --no-dry-run --batch-size 7
storage_counts
[[ "$(sql -c "SELECT count(*) FROM image WHERE content IS NOT NULL AND octet_length(content) > 0")" == "0" ]] ||
  fail "database copies remain after the clear"
[[ "$(row_fingerprint)" == "$fingerprint_before" ]] || fail "the clear changed a row's digest or length"

step "5. VACUUM image (plain): runs beside reads"
sql -c "VACUUM (VERBOSE) image" 2>&1 | tail -3
storage_counts

step "6a. images verify --rehash after the clear"
IMAGE_BYTES_IN_DATABASE=false images verify --rehash

step "6b. The server answers byte for byte as before"
start_server
served_hashes "$WORK_DIRECTORY/served-after.txt"
stop_server
diff "$WORK_DIRECTORY/served-before.txt" "$WORK_DIRECTORY/served-after.txt" >/dev/null ||
  fail "the server answered differently after the clear"
echo "identical: $(wc -l <"$WORK_DIRECTORY/served-after.txt" | tr -d ' ') images"

step "6c. A second clear finds nothing to do"
IMAGE_BYTES_IN_DATABASE=false images clear-database-copies --no-dry-run

step "6d. A collection after the clear writes no bytes to the database"
IMAGE_BYTES_IN_DATABASE=false collect "$PROVIDERS_WITH_BYTES,$PROVIDERS_WITHOUT_BYTES" after-clear
storage_counts
[[ "$(sql -c "SELECT count(*) FROM image WHERE content IS NOT NULL AND octet_length(content) > 0")" == "0" ]] ||
  fail "the collector wrote bytes to the database again"

step "6e. The command refuses to run while IMAGE_BYTES_IN_DATABASE is on"
if IMAGE_BYTES_IN_DATABASE=true images clear-database-copies --no-dry-run >"$WORK_DIRECTORY/refusal.log" 2>&1; then
  fail "the command ran with IMAGE_BYTES_IN_DATABASE=true"
fi
tail -2 "$WORK_DIRECTORY/refusal.log"

step "All checks passed"
