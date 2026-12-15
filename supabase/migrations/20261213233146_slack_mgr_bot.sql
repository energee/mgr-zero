-- The bot is separate from notification installations. No table grants, even
-- to service_role: Slack ingress, OAuth rotation and jobs have narrow RPCs.
create table private.slack_bot_settings (
  brewery_id uuid primary key references public.breweries,
  channel text not null check (channel ~ '^[CG][A-Z0-9]{7,20}$'),
  replies_enabled boolean not null,
  agent_enabled boolean not null
);
create table private.slack_agent_runs (
  id uuid primary key default gen_random_uuid(), brewery_id uuid not null references public.breweries,
  channel text not null, thread_ts text not null, messages jsonb not null,
  created_at timestamptz not null default now(), finished_at timestamptz,
  status text not null default 'running' check (status in ('running','completed','failed','cancelled')),
  events jsonb not null default '[]', unique(id, brewery_id)
);
create index slack_runs_by_thread on private.slack_agent_runs(brewery_id, channel, thread_ts, created_at desc);
create table private.slack_messages (
  id uuid primary key default gen_random_uuid(), brewery_id uuid not null references public.breweries,
  channel text not null, ts text not null, thread_ts text not null, "user" text not null, text text not null,
  created_at timestamptz not null default clock_timestamp(), handled_at timestamptz,
  queued boolean not null, run_id uuid,
  foreign key (run_id,brewery_id) references private.slack_agent_runs(id,brewery_id),
  unique (brewery_id,channel,ts), unique (id,brewery_id)
);
create index slack_pending on private.slack_messages(brewery_id,channel,ts desc) where handled_at is null;
create index slack_thread on private.slack_messages(brewery_id,channel,thread_ts,ts desc);
create index slack_queue on private.slack_messages(brewery_id,channel,thread_ts,created_at) where queued;
create index slack_run_messages on private.slack_messages(run_id,brewery_id);
create table private.slack_posts (
  id uuid primary key default gen_random_uuid(), brewery_id uuid not null references public.breweries,
  actor_id uuid not null, client_id text not null, channel text not null, thread_ts text not null,
  message_id uuid not null, text text not null check (length(text) between 1 and 500),
  reaction boolean not null, created_at timestamptz not null default clock_timestamp(), ts text,
  foreign key (message_id,brewery_id) references private.slack_messages(id,brewery_id)
);
create index slack_posts_by_thread on private.slack_posts(brewery_id,channel,thread_ts,created_at desc);
create index slack_posts_by_message on private.slack_posts(message_id,brewery_id);
create table private.slack_agent_grants (
  brewery_id uuid primary key references public.breweries, seed_hash text not null unique,
  access_token text, refresh_token text, expires_at timestamptz, lease uuid, lease_until timestamptz
);
alter table private.slack_bot_settings enable row level security;
alter table private.slack_messages enable row level security;
alter table private.slack_posts enable row level security;
alter table private.slack_agent_runs enable row level security;
alter table private.slack_agent_grants enable row level security;
revoke all on private.slack_bot_settings, private.slack_messages, private.slack_posts,
  private.slack_agent_runs, private.slack_agent_grants from public, anon, authenticated, service_role;

create function public.get_slack_bot_settings(p_brewery uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.slack_bot_settings;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  select * into s from private.slack_bot_settings where brewery_id = p_brewery;
  return jsonb_build_object('channel',s.channel,'repliesEnabled',coalesce(s.replies_enabled,false),'agentEnabled',coalesce(s.agent_enabled,false));
end $$;

create function public.set_slack_bot_settings(p_brewery uuid,p_channel text,p_connected boolean,p_replies_enabled boolean,p_agent_enabled boolean,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare replay jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  replay := private.claim_command_request(p_brewery,'set_slack_bot_settings',p_request_id,
    jsonb_build_array(p_brewery,p_channel,p_connected,p_replies_enabled,p_agent_enabled));
  if replay is not null then return replay; end if;
  if p_connected then
    insert into private.slack_bot_settings values (p_brewery,p_channel,p_replies_enabled,p_agent_enabled)
    on conflict (brewery_id) do update set channel=p_channel,replies_enabled=p_replies_enabled,agent_enabled=p_agent_enabled;
  else
    delete from private.slack_bot_settings where brewery_id=p_brewery;
  end if;
  -- Disabling automatic work is a cancellation, not a pause with a backlog.
  update private.slack_messages set queued=false where brewery_id=p_brewery and queued
    and not (p_connected and p_agent_enabled and channel=p_channel);
  update private.slack_agent_runs set status='cancelled',finished_at=now() where brewery_id=p_brewery and status='running'
    and not (p_connected and p_agent_enabled and channel=p_channel);
  return private.complete_command_request(p_request_id,public.get_slack_bot_settings(p_brewery));
end $$;

-- Each distinct Slack delivery is itself the durable queue entry. A retry
-- cannot reset handled_at, extend the quiet period or schedule another run.
create function public.enqueue_slack_message(p_brewery uuid,p_channel text,p_ts text,p_thread text,p_user text,p_text text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare automatic boolean;
begin
  select agent_enabled into automatic from private.slack_bot_settings where brewery_id=p_brewery and channel=p_channel for update;
  if not found then return false; end if;
  insert into private.slack_messages(brewery_id,channel,ts,thread_ts,"user",text,queued)
    values(p_brewery,p_channel,p_ts,p_thread,p_user,p_text,automatic) on conflict (brewery_id,channel,ts) do nothing;
  return found and automatic;
end $$;

create function private.slack_agent_channel(p_brewery uuid) returns text
language plpgsql stable set search_path = '' as $$
declare dest text;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  if auth.jwt()->>'client_id' is null then raise insufficient_privilege; end if;
  select channel into dest from private.slack_bot_settings where brewery_id=p_brewery;
  if not found then raise exception 'MGR channel bot is disconnected.'; end if;
  return dest;
end $$;
revoke all on function private.slack_agent_channel(uuid) from public,anon,authenticated,service_role;

create function public.list_slack_messages(p_brewery uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare dest text := private.slack_agent_channel(p_brewery);
begin
  return (select coalesce(jsonb_agg(m order by m.ts desc),'[]') from (
    select id as "messageId",ts,thread_ts,"user",text from private.slack_messages
    where brewery_id=p_brewery and channel=dest and handled_at is null order by ts desc limit 50
  ) m);
end $$;

create function public.mark_slack_message_handled(p_brewery uuid,p_message uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare dest text := private.slack_agent_channel(p_brewery);
begin
  update private.slack_messages set handled_at=coalesce(handled_at,now()),queued=false
    where brewery_id=p_brewery and channel=dest and id=p_message;
  if not found then raise exception 'Unknown Slack message.' using errcode='MG404'; end if;
end $$;

alter table public.agent_proposals add column slack_channel text, add column slack_thread_ts text;

-- Persist intent before contacting Slack, including on ambiguous timeouts.
-- Serialize the check and reservation; reactions never consume a reply slot.
create function public.reserve_slack_post(p_brewery uuid,p_message uuid,p_text text,p_reaction boolean,p_proposal uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare dest text := private.slack_agent_channel(p_brewery); m private.slack_messages; post_id uuid;
begin
  perform 1 from private.slack_bot_settings where brewery_id=p_brewery and channel=dest and replies_enabled for update;
  if not found then raise exception 'Slack replies are off.'; end if;
  select * into m from private.slack_messages where id=p_message and brewery_id=p_brewery and channel=dest;
  if not found then raise exception 'Unknown Slack message.' using errcode='MG404'; end if;
  if p_proposal is not null and not exists (select 1 from public.agent_proposals where id=p_proposal
      and brewery_id=p_brewery and actor_id=auth.uid() and client_id=auth.jwt()->>'client_id'
      and status='pending' and expires_at>now() and slack_channel=dest and slack_thread_ts=m.thread_ts)
    then raise exception 'No waiting proposal for this thread.'; end if;
  if not p_reaction and exists (select 1 from private.slack_posts where brewery_id=p_brewery and channel=dest
      and thread_ts=m.thread_ts and not reaction and created_at>clock_timestamp()-interval '30 seconds')
    then raise exception 'Wait 30 seconds between replies in this thread.' using errcode='MG409'; end if;
  insert into private.slack_posts(brewery_id,actor_id,client_id,channel,thread_ts,message_id,text,reaction)
    values(p_brewery,auth.uid(),auth.jwt()->>'client_id',dest,m.thread_ts,m.id,p_text,p_reaction) returning id into post_id;
  return jsonb_build_object('id',post_id,'channel',dest,'thread',m.thread_ts,'ts',m.ts);
end $$;
create function public.finish_slack_post(p_id uuid,p_ts text) returns void
language sql security definer set search_path = '' as $$
  update private.slack_posts set ts=p_ts where id=p_id and ts is null
$$;

-- An agent may only insert proposals, never update them. Resolve the origin
-- before insertion while preserving the existing size and pending-count caps.
drop function public.create_agent_proposal(uuid,text,jsonb);
create function public.create_agent_proposal(p_brewery uuid,p_command text,p_input jsonb,p_slack_message uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_client text := auth.jwt()->>'client_id';
  v_row public.agent_proposals;
  dest text; root text;
begin
  if v_client is null then raise exception 'only an agent proposes' using errcode='42501'; end if;
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  if octet_length(p_input::text) > 65536 then
    raise exception 'This proposed change is too large. Propose it in smaller parts.';
  end if;
  if (select count(*) from public.agent_proposals
      where brewery_id=p_brewery and actor_id=auth.uid() and client_id=v_client
        and status='pending' and expires_at>now()) >= 50 then
    raise exception 'Too many changes are waiting for approval. Wait until the person decides some of them.';
  end if;
  if p_slack_message is not null then
    dest := private.slack_agent_channel(p_brewery);
    select thread_ts into root from private.slack_messages
      where id=p_slack_message and brewery_id=p_brewery and channel=dest;
    if not found then raise exception 'Unknown Slack message.' using errcode='MG404'; end if;
  end if;
  insert into public.agent_proposals(brewery_id,actor_id,client_id,command,input,slack_channel,slack_thread_ts)
    values(p_brewery,auth.uid(),v_client,p_command,p_input,dest,root) returning * into v_row;
  return jsonb_build_object('id',v_row.id,'expiresAt',v_row.expires_at);
end $$;

-- Both after() and the recovery cron claim here. Serialize with ingress, not
-- with the model call. A claimed batch is never replayed after a partial post.
create function public.claim_slack_run(p_brewery uuid,p_thread text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare dest text; root text; batch jsonb; run uuid;
begin
  select channel into dest from private.slack_bot_settings where brewery_id=p_brewery and agent_enabled for update;
  if not found then return null; end if;
  update private.slack_agent_runs set status='failed',finished_at=now() where brewery_id=p_brewery and status='running' and created_at<now()-interval '3 minutes';
  select m.thread_ts into root from private.slack_messages m where m.brewery_id=p_brewery and m.channel=dest and m.queued
    and (p_thread is null or m.thread_ts=p_thread)
    and not exists (select 1 from private.slack_agent_runs r where r.brewery_id=p_brewery and r.channel=dest and r.thread_ts=m.thread_ts and r.status='running')
    group by m.thread_ts having max(m.created_at)<=clock_timestamp()-interval '30 seconds' order by max(m.created_at) limit 1;
  if not found then return null; end if;
  select jsonb_agg(item order by item.ts) into batch from (
    select id as "messageId",ts,"user",text,false as context from private.slack_messages
      where brewery_id=p_brewery and channel=dest and thread_ts=root and queued
    union all (select id,ts,"user",text,true from private.slack_messages
      where brewery_id=p_brewery and channel=dest and thread_ts=root and not queued order by ts desc limit 12)
    union all (select null,ts,'MGR',text,true from private.slack_posts
      where brewery_id=p_brewery and channel=dest and thread_ts=root and not reaction and ts is not null order by ts desc limit 6)
  ) item;
  insert into private.slack_agent_runs(brewery_id,channel,thread_ts,messages) values(p_brewery,dest,root,batch) returning id into run;
  update private.slack_messages set run_id=run,queued=false where brewery_id=p_brewery and channel=dest and thread_ts=root and queued;
  return jsonb_build_object('id',run,'messages',batch);
end $$;

create function public.record_slack_run(p_id uuid,p_event jsonb default null,p_status text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_event is null and p_status is null then
    return exists(select 1 from private.slack_agent_runs where id=p_id and status='running');
  end if;
   update private.slack_agent_runs set events=case when p_event is null then events else events || jsonb_build_array(p_event) end,
    status=coalesce(p_status,status),finished_at=case when p_status is not null then now() end
    where id=p_id and status='running';
  return found;
end $$;

-- Refresh tokens rotate. Only one worker can exchange the current grant.
create function public.lease_slack_grant(p_brewery uuid,p_seed text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g private.slack_agent_grants; ticket uuid := gen_random_uuid();
begin
  insert into private.slack_agent_grants(brewery_id,seed_hash) values(p_brewery,p_seed)
    on conflict (brewery_id) do nothing;
  select * into g from private.slack_agent_grants where brewery_id=p_brewery for update;
  if g.seed_hash=p_seed then
    if g.expires_at>now()+interval '2 minutes' then return jsonb_build_object('accessToken',g.access_token); end if;
    if g.lease_until>now() then return null; end if;
  else
    update private.slack_agent_grants set seed_hash=p_seed,access_token=null,refresh_token=null,expires_at=null where brewery_id=p_brewery;
    g.refresh_token := null;
  end if;
  update private.slack_agent_grants set lease=ticket,lease_until=now()+interval '15 seconds' where brewery_id=p_brewery;
  return jsonb_build_object('lease',ticket,'refreshToken',g.refresh_token);
end $$;
create function public.save_slack_grant(p_brewery uuid,p_lease uuid,p_access text,p_refresh text,p_seconds integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.slack_agent_grants set access_token=p_access,refresh_token=p_refresh,expires_at=now()+make_interval(secs=>p_seconds),lease=null,lease_until=null
    where brewery_id=p_brewery and lease=p_lease;
  if not found then raise exception 'Slack agent grant lease expired.'; end if;
end $$;

revoke all on function public.get_slack_bot_settings(uuid), public.set_slack_bot_settings(uuid,text,boolean,boolean,boolean,uuid),
  public.list_slack_messages(uuid),public.mark_slack_message_handled(uuid,uuid),public.reserve_slack_post(uuid,uuid,text,boolean,uuid),
  public.create_agent_proposal(uuid,text,jsonb,uuid),public.enqueue_slack_message(uuid,text,text,text,text,text),public.finish_slack_post(uuid,text),
  public.claim_slack_run(uuid,text),public.record_slack_run(uuid,jsonb,text),public.lease_slack_grant(uuid,text),
  public.save_slack_grant(uuid,uuid,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_slack_bot_settings(uuid), public.set_slack_bot_settings(uuid,text,boolean,boolean,boolean,uuid),
  public.list_slack_messages(uuid),public.mark_slack_message_handled(uuid,uuid),public.reserve_slack_post(uuid,uuid,text,boolean,uuid),
  public.create_agent_proposal(uuid,text,jsonb,uuid) to authenticated;
grant execute on function public.enqueue_slack_message(uuid,text,text,text,text,text),public.finish_slack_post(uuid,text),
  public.claim_slack_run(uuid,text),public.record_slack_run(uuid,jsonb,text),public.lease_slack_grant(uuid,text),
  public.save_slack_grant(uuid,uuid,text,text,integer) to service_role;
