#!/usr/bin/env bash
# Run inside pg_virtualenv. Never install a probe in an application database.
set -euo pipefail
export PGHOST=127.0.0.1 PGDATABASE=dreaming_rpc
createdb -p "${PGPORT:?run inside pg_virtualenv}" "$PGDATABASE"
psql -X -v ON_ERROR_STOP=1 <<'SQL'
create role probe nologin;
grant probe to current_user;
grant usage on schema public to probe;
create function public.measure(p_child_qty numeric) returns text
  language sql immutable as 'select p_child_qty::text';
grant execute on function public.measure(numeric) to probe;
SQL

export PGRST_DB_URI="postgresql://127.0.0.1:$PGPORT/$PGDATABASE?user=${PGUSER:?}"
export PGRST_DB_ANON_ROLE=probe PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=39176
"$1" &
server=$!
trap 'kill "$server"' EXIT
url="http://127.0.0.1:$PGRST_SERVER_PORT"
curl --fail-with-body -sS --retry 5 --retry-connrefused --max-time 5 "$url/" -o /dev/null
while IFS= read -r value; do
  actual=$(curl -fsS --max-time 5 -H 'Content-Type: application/json' \
    -d "{\"p_child_qty\":$value}" "$url/rpc/measure")
  echo "JSON $value -> numeric::text $actual"
  [[ $actual == "\"$value\"" ]] || exit 1
done < "$2"
