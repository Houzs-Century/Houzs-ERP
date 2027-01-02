#!/usr/bin/env bash
# Restores one unlocked backup (the folder holding <name>.dump, manifest.tsv and
# extensions.txt) into an EMPTY scratch database on this machine and compares
# every table's row count with manifest.tsv. Any difference fails. Used by
# .github/workflows/restore-drill.yml; the same command works on a Mac.
#
#   DRILL_DATABASE_URL=postgresql://postgres:...@localhost:5432/drill \
#     scripts/backup-restore-drill.sh <folder>
#
# Prints table names and how many tables differ, never a row and never a count:
# this repository is public and so are its run logs.
set -euo pipefail
dir="${1:?name the folder holding the unlocked backup}"
url="${DRILL_DATABASE_URL:?DRILL_DATABASE_URL is not set}"
case "$url" in
  *@localhost[:/]*|*@127.0.0.1[:/]*) ;;
  *) echo "::error::the drill restores into a scratch database on this machine only"; exit 1 ;;
esac

shopt -s nullglob
dumps=("$dir"/*.dump)
[ "${#dumps[@]}" -eq 1 ] || { echo "::error::expected one .dump in the backup, found ${#dumps[@]}"; exit 1; }
[ -s "$dir/manifest.tsv" ] || { echo "::error::the backup has no manifest.tsv, so the restore cannot be checked"; exit 1; }
q() { psql "$url" -X -q -At -v ON_ERROR_STOP=1 "$@"; }

dumped=$(pg_restore -l "${dumps[0]}" | sed -n 's/^; *Dumped from database version: \([0-9]*\).*/\1/p' | head -1)
server=$(( $(q -c "show server_version_num") / 10000 ))
if [ "$dumped" != "$server" ]; then
  echo "::error::the backup is from Postgres ${dumped:-?} and the scratch database is Postgres $server: set the drill to production's version"
  exit 1
fi
present=$(q -c "select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")
[ "$present" -eq 0 ] || { echo "::error::the scratch database is not empty ($present tables), nothing restored"; exit 1; }

q <<'SQL'
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I nologin', r); end if;
  end loop;
end $$;
create schema if not exists extensions;
SQL
q -c "alter database \"$(q -c 'select current_database()')\" set search_path = \"\$user\", public, extensions"
missing=0
while IFS='|' read -r name nsp; do
  [ -n "$name" ] || continue
  if ! q -c "create schema if not exists \"$nsp\"; create extension if not exists \"$name\" schema \"$nsp\"" 2> /dev/null; then
    missing=$((missing + 1))
  fi
done < "$dir/extensions.txt"

log="$(mktemp)"
trap 'rm -f "$log" "$log.want" "$log.got"' EXIT
pg_restore --no-owner --no-privileges --dbname="$url" "${dumps[0]}" 2> "$log" || true
errors=$(grep -c "error:" "$log" || true)

sort "$dir/manifest.tsv" > "$log.want"
q -F "$(printf '\t')" > "$log.got" <<SQL
create temp table want (s text, t text, n bigint);
\copy want from '$log.want'
select format('select %L, %L, count(*) from %I.%I', s, t, s, t) from want
 where to_regclass(format('%I.%I', s, t)) is not null order by s, t \gexec
SQL
sort -o "$log.got" "$log.got"
tables=$(wc -l < "$log.want" | tr -d ' ')
differing=$(comm -23 "$log.want" "$log.got" | cut -f1,2 | tr '\t' '.')
bad=$(printf '%s\n' "$differing" | grep -c . || true)

echo "restored Postgres $dumped backup: $tables tables compared, $bad differ, $errors restore errors, $missing extensions not available here"
if [ "$bad" -gt 0 ]; then
  printf '%s\n' "$differing" | sed 's/^/  differs or missing: /'
  echo "::error::$bad of $tables tables did not come back with the row count they had when the backup was taken"
  exit 1
fi
echo "::notice::restore drill passed: all $tables tables came back with the row counts of the backup"
