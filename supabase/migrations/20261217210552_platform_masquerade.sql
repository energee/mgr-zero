-- One existing, verified operator. A later signup cannot inherit this grant.
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}') || '{"superadmin":true}'::jsonb
where lower(email) = 'ted@lolev.beer' and email_confirmed_at is not null
  and deleted_at is null and not is_anonymous and (banned_until is null or banned_until <= now());

-- Keep the audit trail even if either Auth account or the login session is deleted.
create table private.masquerade_sessions (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null,
  auth_session_id uuid not null,
  target_id uuid not null check (target_id <> operator_id),
  proof_hash bytea not null unique,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes',
  ended_at timestamptz
);
create unique index one_masquerade_per_login on private.masquerade_sessions(auth_session_id) where ended_at is null;
create table private.masquerade_commands (
  session_id uuid not null references private.masquerade_sessions(id),
  attempted_at timestamptz not null default now(),
  brewery_id uuid not null,
  command_name text not null,
  request_id uuid not null
);
create index on private.masquerade_commands(session_id, attempted_at);
alter table private.masquerade_sessions enable row level security;
alter table private.masquerade_commands enable row level security;
revoke all on private.masquerade_sessions, private.masquerade_commands from public, anon, authenticated, service_role;

create function private.can_masquerade(p_actor uuid, p_session uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = p_actor and s.id = p_session and s.oauth_client_id is null
      and (s.not_after is null or s.not_after > now())
      and lower(u.email) = 'ted@lolev.beer' and u.email_confirmed_at is not null
      and u.raw_app_meta_data @> '{"superadmin":true}' and u.deleted_at is null
      and not u.is_anonymous and (u.banned_until is null or u.banned_until <= now())
  )
$$;
revoke all on function private.can_masquerade(uuid,uuid) from public, anon, authenticated, service_role;

-- A single account may have staff and buyer memberships. Match the selected
-- row again on start, including the no-membership case.
create view private.masquerade_targets with (security_invoker = true) as
select u.id as user_id, u.email::text, coalesce(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name') as name,
       m.brewery_id, b.name as brewery_name, m.customer_id, m.customer_name, coalesce(m.roles, '{}'::text[]) as roles
from auth.users u left join (
  select bu.user_id, bu.brewery_id, null::uuid as customer_id, null::text as customer_name, bu.roles::text[]
  from public.brewery_users bu
  union all
  select cu.user_id, c.brewery_id, c.id, c.name, array['customer']::text[]
  from public.customer_users cu join public.customers c on c.id = cu.customer_id
) m on m.user_id = u.id left join public.breweries b on b.id = m.brewery_id
where u.deleted_at is null and not u.is_anonymous and u.email is not null
  and (u.banned_until is null or u.banned_until <= now());
revoke all on private.masquerade_targets from public, anon, authenticated, service_role;

create function public.search_masquerade_users(p_query text)
returns table(user_id uuid, email text, name text, brewery_id uuid, brewery_name text, customer_id uuid, customer_name text, roles text[])
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.jwt() ? 'client_id' or not private.can_masquerade(auth.uid(), (auth.jwt()->>'session_id')::uuid) then
    raise insufficient_privilege;
  end if;
  return query select t.* from private.masquerade_targets t
    where t.user_id <> auth.uid()
      and strpos(lower(concat_ws(' ',t.name,t.email,t.brewery_name,t.customer_name,t.user_id)), lower(btrim(p_query))) > 0
    order by t.email, t.brewery_name, t.customer_name, t.user_id, t.brewery_id, t.customer_id limit 40;
end $$;

-- Only the application can issue the proof. A browser cannot use its own
-- session cookie to send unrestricted target RPCs directly to PostgREST.
create function public.start_masquerade(p_actor uuid, p_session uuid, p_target uuid, p_brewery uuid, p_customer uuid, p_proof text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_masquerade(p_actor, p_session) or p_actor = p_target or not exists (
    select 1 from private.masquerade_targets t where t.user_id = p_target
      and t.brewery_id is not distinct from p_brewery and t.customer_id is not distinct from p_customer
  ) then return false; end if;
  update private.masquerade_sessions set ended_at = now() where auth_session_id = p_session and ended_at is null;
  insert into private.masquerade_sessions(operator_id, auth_session_id, target_id, proof_hash)
  values (p_actor, p_session, p_target, sha256(convert_to(p_proof,'UTF8')));
  return true;
end $$;
revoke all on function public.start_masquerade(uuid,uuid,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.start_masquerade(uuid,uuid,uuid,uuid,uuid,text) to service_role;

-- PostgREST calls this before each REST query, including RPCs. Switch only
-- transaction-local claims, never the Postgres role or the Auth session.
create schema mgr_gateway;
revoke all on schema mgr_gateway from public;
grant usage on schema mgr_gateway to anon, authenticated, service_role;
create function mgr_gateway.apply_masquerade() returns void
language plpgsql security definer set search_path = '' as $$
declare
  headers text := current_setting('request.headers', true);
  proof text;
  active record;
begin
  if position('"x-mgr-masquerade"' in headers) = 0 then return; end if;
  proof := headers::jsonb->>'x-mgr-masquerade';
  if proof is null then return; end if;
  select s.id, s.target_id, u.email into active
    from private.masquerade_sessions s join auth.users u on u.id = s.target_id
    where s.proof_hash = sha256(convert_to(proof,'UTF8')) and s.ended_at is null and s.expires_at > now()
      and auth.role() = 'authenticated' and not (auth.jwt() ? 'client_id')
      and s.operator_id = auth.uid() and s.auth_session_id = (auth.jwt()->>'session_id')::uuid
      and private.can_masquerade(s.operator_id, s.auth_session_id)
      and u.deleted_at is null and not u.is_anonymous and (u.banned_until is null or u.banned_until <= now());
  if not found then raise insufficient_privilege using message = 'Switch user session ended'; end if;
  perform set_config('mgr.masquerade_id', active.id::text, true);
  perform set_config('request.jwt.claim.sub', active.target_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', active.target_id, 'email', active.email, 'role', 'authenticated')::text, true);
end $$;
revoke all on function mgr_gateway.apply_masquerade() from public;
grant execute on function mgr_gateway.apply_masquerade() to anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_db_role_setting s, unnest(s.setconfig) setting
    where s.setrole = 'authenticator'::regrole and setting like 'pgrst.db_pre_request=_%'
      and setting <> 'pgrst.db_pre_request=mgr_gateway.apply_masquerade') then
    raise exception 'An existing PostgREST pre-request hook must not be replaced';
  end if;
end $$;
alter role authenticator set pgrst.db_pre_request = 'mgr_gateway.apply_masquerade';
notify pgrst, 'reload config';

create function public.current_masquerade() returns table(user_id uuid, email text, operator_id uuid, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.target_id, u.email::text, s.operator_id, s.expires_at
  from private.masquerade_sessions s join auth.users u on u.id = s.target_id
  where s.id = nullif(current_setting('mgr.masquerade_id', true),'')::uuid and s.target_id = auth.uid()
$$;

create function public.audit_masquerade_command(p_name text, p_request_id uuid, p_brewery uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.masquerade_commands(session_id, brewery_id, command_name, request_id)
    select s.id, p_brewery, p_name, p_request_id from private.masquerade_sessions s
    where s.id = nullif(current_setting('mgr.masquerade_id', true),'')::uuid and s.target_id = auth.uid();
  return found;
end $$;

create function public.end_masquerade(p_proof text) returns void
language sql security definer set search_path = '' as $$
  update private.masquerade_sessions set ended_at = now()
  where proof_hash = sha256(convert_to(p_proof,'UTF8')) and ended_at is null
    and operator_id = auth.uid() and auth_session_id = (auth.jwt()->>'session_id')::uuid and not (auth.jwt() ? 'client_id')
$$;
revoke all on function public.search_masquerade_users(text), public.current_masquerade(),
  public.audit_masquerade_command(text,uuid,uuid), public.end_masquerade(text) from public, anon, service_role;
grant execute on function public.search_masquerade_users(text), public.current_masquerade(),
  public.audit_masquerade_command(text,uuid,uuid), public.end_masquerade(text) to authenticated;
