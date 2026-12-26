<!-- How to take a Production backup, and how to restore one into an empty Supabase database, as rehearsed on 2026-12-24 (#1615, gates B1 and B2). -->
# Back up and restore Production

A backup is three files: `roles.sql`, `schema.sql` and `data.sql`.
They load into an **empty** Supabase database, in that order. Loaded as they are, they fail; follow the steps below.
`data.sql` must hold `COPY` blocks, which `supabase db dump --data-only --use-copy` writes. Without `--use-copy` it holds `INSERT` lines, and step 4 does not fit them.

The files hold real customer records. Once QuickBooks or Square is connected, `data.sql` also holds their access tokens in plain text.
Keep the files, and any copy you restore, private and out of Git.

## Take a backup

Take one before every release that has a migration (owner, 2026-12-25). Merging the
release applies its migrations, so take the backup before that merge. The dump only
reads Production, and it needs Docker running.

Run this from the repository, with Production's project ref as `REF` and a new folder
outside the repository as `DIR`:

```sh
umask 077 && mkdir "$DIR"
bunx supabase db dump "--remote=$REF" --role-only -f "$DIR/roles.sql"
bunx supabase db dump "--remote=$REF" -f "$DIR/schema.sql"
bunx supabase db dump "--remote=$REF" --data-only --use-copy -f "$DIR/data.sql"
(cd "$DIR" && shasum -a 256 roles.sql schema.sql data.sql > SHA256SUMS)
```

Stop if a command fails or a file is empty. Record the time, the commit Production was
running and the three checksums in the release PR. Never put the files there.

## Before you restore

1. Name the target and confirm it is empty. Never restore over Production without the owner's go-ahead.
2. Check the files: `shasum -c SHA256SUMS`.
3. Find the commit Production was running when the backup was taken. Step 5 needs it.
4. Check out the commit the restored site will run, normally `origin/main`. Step 5 applies every migration in that checkout, so a `dev` checkout would apply unreleased ones.

Set `DB` to the target's connection string, then define:

```sh
load() { psql "$DB" -v ON_ERROR_STOP=1 -q "$@"; }
```

## Restore steps

1. **Roles.** `supabase_admin` belongs to Supabase, and changing it stops the load. Leave that line out.

   ```sh
   grep -v '"supabase_admin"' roles.sql > roles.filtered.sql
   load -1 -f roles.filtered.sql
   ```

2. **Prepare the database.** The first two lines let the chat tables get their owner.
   The loop matters for security: an empty project gives `anon` and `authenticated` extra rights, including `TRUNCATE`, on every table created in it.

   ```sh
   load -c 'grant mgr_chat_sdk to postgres' -c 'create schema if not exists chat_sdk'
   load -c 'grant create on schema chat_sdk to mgr_chat_sdk'
   for kind in tables sequences functions; do
     load -c "alter default privileges for role postgres in schema public revoke all on $kind from anon, authenticated, service_role"
   done
   ```

3. **Schema.** Load it, then add the invite trigger.
   The backup leaves out Supabase's own `auth` schema, so it lacks the trigger, and staff and buyer invites would fail without it.

   ```sh
   load -1 -f schema.sql
   load -c 'create trigger bind_invited_auth_user after insert or update of invited_at on auth.users for each row execute function private.bind_invited_auth_user()'
   ```

4. **Data.** Only Supabase may write `storage.buckets_vectors` and `storage.vector_indexes`.
   Copy `data.sql` to `data.filtered.sql`. If the copy has a `COPY` block for either table, confirm the block is empty and remove it. Newer CLI versions leave them out.
   Load the copy with `load -1 -f data.filtered.sql`.
   Then take back the grant from step 2, which the chat tables needed until now, and run `analyze`, because a fresh restore has no planner statistics:

   ```sh
   load -c 'revoke mgr_chat_sdk from postgres'
   load -c analyze
   ```

5. **Migration history.** The backup does not include it, so the database looks as if no migration ever ran.
   Mark every migration in the backup's commit as applied, then apply the newer ones:

   ```sh
   git ls-tree --name-only <commit> supabase/migrations/ | sed 's:.*/::; s/_.*//' > versions.txt
   wc -l versions.txt
   ```

   Stop if `versions.txt` is empty. With no versions named, `repair` marks every local migration as applied and the newer ones never run.

   ```sh
   xargs bunx supabase migration repair --status applied "--remote=$DB" < versions.txt
   bunx supabase migration up "--remote=$DB"
   ```

   Each command prints its target. If it stops there, check the target and repeat with `--yes`. Some CLI versions do not stop for a local database.

## Check it

- Each table has as many rows as its `COPY` block in `data.sql`.
- `anon` and `authenticated` cannot truncate anything. This must return no rows:

  ```sql
  select table_name, grantee from information_schema.role_table_grants
  where table_schema = 'public' and privilege_type = 'TRUNCATE' and grantee in ('anon', 'authenticated');
  ```

- A staff member can sign in and open an order.

Set the restored site's environment values too (`.env.example`).
Slack needs two of them:

- `CHAT_SDK_ENCRYPTION_KEY` must be the same key as before, or Slack must be connected again.
- The backup has no password for the `mgr_chat_runtime` login. Set one with `\password mgr_chat_runtime` and put it in `CHAT_STATE_DATABASE_URL` ([`slack-setup.md`](slack-setup.md)).

## Rehearsal, 2026-12-24

The backup taken on 2026-12-21 was restored into an empty local Supabase stack.

| Check | Result |
| --- | --- |
| Load time | Under 10 seconds |
| Row counts | All 181 tables matched the backup |
| 25 later migrations, 7 of them unreleased | All applied; no existing value changed |
| Schema compared with one built from migrations | Same, except the two differences below |
| Triggers, policies, roles and buckets outside that schema | Only the invite trigger was missing; step 3 adds it |

- Production has `public.rls_auto_enable()`, which no migration creates. It is written to run from an event trigger, and the dump holds no event triggers. If Production has one, a restore loses it: compare `select evtname, evtenabled from pg_event_trigger` on both.
- Production lacks 13 column grants on `chat_installations` that the baseline migration makes. No page reads that table as a signed-in user.

Not covered: a hosted Supabase target, the Auth and Vercel settings around the database, or anything written after the backup.
