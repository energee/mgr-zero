-- Old Join clients (including an app rollback) still save `name` after the
-- one-time invited_person_name backfill. Resolve labels on read, without an
-- Auth trigger or metadata writes. These values are display-only; every caller
-- keeps its existing membership, role, request-scope and Slack proof checks.
create function private.staff_identity_label(p_metadata jsonb, p_email text, p_user uuid) returns text
language sql immutable set search_path = '' as $$
  select case when profile_name is not null
    then profile_name || ' <' || coalesce(nullif(p_email, ''), p_user::text) || '>'
    else coalesce(nullif(p_email, ''), p_user::text, 'staff') end
  from (select coalesce(
    case when jsonb_typeof(p_metadata->'full_name') = 'string' then nullif(btrim(p_metadata->>'full_name'), '') end,
    case when jsonb_typeof(p_metadata->'name') = 'string' then nullif(btrim(p_metadata->>'name'), '') end
  ) as profile_name) profile;
$$;
revoke all on function private.staff_identity_label(jsonb,text,uuid) from public,anon,authenticated,service_role;

-- Change only the metadata argument in the installed definitions. In particular,
-- keep close_tap's keg depletion and get_chat_link_intent's all-staff guard.
do $migration$
declare
  target regprocedure;
  definition text;
  old_argument constant text := 'raw_user_meta_data->>''full_name''';
begin
  foreach target in array array[
    'public.list_team_members(uuid)'::regprocedure,
    'public.get_qbo_sync_status(uuid)'::regprocedure,
    'public.list_open_taps(uuid,uuid)'::regprocedure,
    'public.list_tap_history(uuid,uuid)'::regprocedure,
    'private.close_tap(uuid,uuid,numeric,text,uuid)'::regprocedure,
    'public.list_chat_user_links(uuid)'::regprocedure,
    'public.get_chat_link_intent(uuid,text)'::regprocedure,
    'private.slack_requester(uuid,text,text)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if strpos(definition, old_argument) = 0 then
      raise exception 'unexpected profile name argument in %', target;
    end if;
    execute replace(definition, old_argument, 'raw_user_meta_data');
  end loop;
end $migration$;

drop function private.staff_identity_label(text,text,uuid);
