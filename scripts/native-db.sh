#!/usr/bin/env bash
# One stable CLI project per purpose, not per git branch. All worktrees use
# the same app ports and the same exclusively locked, disposable test stack.
set -euo pipefail
checkout=$PWD
cd "$(dirname "$0")/.."
action=${1:-}
case "$action" in
  start|stop|status|env|migrate|sync|stop-test)
    if [ -z "${MGR_TEST_DB_LOCK_FD:-}" ]; then
      exec perl scripts/test-db-lock.pl ex bash scripts/native-db.sh "$action"
    fi ;;
  --start-test|--reset-test) ;; # internal to the locked scripts/test-db.sh
  *) echo 'usage: bash scripts/native-db.sh start|stop|status|env|migrate|sync|stop-test' >&2; exit 2 ;;
esac
perl scripts/test-db-lock.pl check
umask 077
unset SUPABASE_STACK SUPABASE_EXPERIMENTAL_STACK
export SUPABASE_EXPERIMENTAL_STACK_ENABLED=1
case "$action" in
  *-test) project=test; api=54351; db=54352 ;;
  *) project=dev; api=54341; db=54342 ;;
esac
# Outside Git so a branch switch cannot silently select a different database.
root="$HOME/.supabase/mgr-local/$project"
config="$root/supabase"
cli() { bunx --no-install supabase "$@" --workdir "$root"; }

# Check the running stack, not just the config: a second start can reuse
# old settings. Never publish credentials or reset a different database.
check_endpoints() {
  if ! jq -e --argjson db "$db" --argjson api "$api" '
    .runtime == "native" and
    .endpoints["database.sql"].port == $db and .endpoints["rest.http"].port == $api and
    all(.endpoints[]; .address == "127.0.0.1")' >/dev/null; then
    echo "Unexpected native $project endpoints; stopping the stack" >&2
    cli stop >&2
    exit 1
  fi
  # On macOS a legacy Docker wildcard listener can coexist with the native
  # IPv4 socket. Refuse to use that pair even if the CLI reports loopback.
  local listeners
  listeners=$(lsof -nP -iTCP:"$api-$((api+3))" -sTCP:LISTEN -Fn)
  if grep '^n' <<< "$listeners" | grep -v '^n127\.0\.0\.1:' >&2; then
    echo "Conflicting $project listener; stop the legacy stack before continuing" >&2
    exit 1
  fi
}

case "$action" in
  stop|stop-test) cli stop; exit ;;
  status) cli status --output-format text; exit ;;
  env) cli status --output-format json | check_endpoints; cli status --env --output-format text; exit ;;
  sync)
    cli status --output-format json | check_endpoints
    # Production uses the main checkout's standard CLI link, not a native stack.
    unset SUPABASE_EXPERIMENTAL_STACK_ENABLED
    exec node scripts/sync-db.mjs ;;
  --reset-test)
    cli status --output-format json | check_endpoints
    cli db reset
    exit ;;
esac

# Templates must be real files inside the project. Migrations can use the
# same symlink layout as tests/supabase; bind it to the lock holder's tree.
mkdir -p "$config"
if [ "$project" = dev ]; then checkout=$PWD; fi
ln -sfn "$checkout/supabase/migrations" "$config/migrations"
if [ "$action" = migrate ]; then
  cli status --output-format json | check_endpoints
  cli migration up
  exit
fi
cp supabase/supabase.lock "$config/"
if [ "$project" = test ]; then
  cp "$checkout/tests/supabase/supabase/config.toml" "$config/"
  scripts/test-stack-templates.sh "$config/.temp/templates" "$checkout"
else
  cp supabase/config.toml "$config/"
  mkdir -p "$config/templates"
  cp supabase/templates/*.html "$config/templates/"
  if [ -f supabase/seed.sql ]; then ln -sfn "$PWD/supabase/seed.sql" "$config/seed.sql"; fi
fi
started=$(cli start --runtime native --preparation on-demand --frozen --output-format json)
check_endpoints <<< "$started"
if [ "$project" = test ]; then
  cli status --env --output-format text
else
  echo "Native Supabase: API http://127.0.0.1:$api, database 127.0.0.1:$db"
fi
