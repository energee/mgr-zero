-- Keep actor_id as the original grant owner for session audit, agent reads,
-- throttling and Slack post receipts. Only the human decision can move.
alter table public.agent_proposals
  add column reviewer_id uuid references auth.users(id),
  add column slack_requester_id uuid references auth.users(id),
  add column slack_requester_name text,
  add column slack_agent_name text;
create index agent_proposals_reviewer on public.agent_proposals (brewery_id,coalesce(reviewer_id,actor_id),status);

alter policy actor_read on public.agent_proposals using (
  brewery_id in (select public.my_brewery_ids()) and
  case when (select auth.jwt()->>'client_id') is null
    then coalesce(reviewer_id,actor_id) = (select auth.uid())
    else actor_id = (select auth.uid()) and client_id = (select auth.jwt()->>'client_id') end
);

-- Only signed, workspace-checked events received after this migration have a
-- team id. Do not infer a workspace for historical messages from today's config.
alter table private.slack_messages add column team_id text;
drop function public.enqueue_slack_message(uuid,text,text,text,text,text);
create function public.enqueue_slack_message(p_brewery uuid,p_channel text,p_ts text,p_thread text,p_user text,p_text text,p_team text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare automatic boolean;
begin
  select agent_enabled into automatic from private.slack_bot_settings where brewery_id=p_brewery and channel=p_channel for update;
  if not found then return false; end if;
  insert into private.slack_messages(brewery_id,channel,ts,thread_ts,"user",text,queued,team_id)
    values(p_brewery,p_channel,p_ts,p_thread,p_user,p_text,automatic,p_team) on conflict (brewery_id,channel,ts) do nothing;
  return found and automatic;
end $$;
revoke all on function public.enqueue_slack_message(uuid,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.enqueue_slack_message(uuid,text,text,text,text,text,text) to service_role;

-- PostgREST is also callable directly by OAuth clients. Never accept a choice
-- of reviewer or eligible roles from them. Only MGR's server can attest to the
-- command registry's roles. The authenticated insert consumes that proof once.
create table private.slack_proposal_permits (
  id uuid primary key default gen_random_uuid(), brewery_id uuid not null,
  actor_id uuid not null, client_id text not null, message_id uuid not null,
  command text not null, roles public.staff_role[] not null,
  expires_at timestamptz not null default now()+interval '1 minute',
  foreign key (message_id,brewery_id) references private.slack_messages(id,brewery_id) on delete cascade
);
create index slack_permit_message on private.slack_proposal_permits(brewery_id,message_id);
alter table private.slack_proposal_permits enable row level security;
revoke all on private.slack_proposal_permits from public,anon,authenticated,service_role;
create function public.prepare_slack_proposal(p_brewery uuid,p_actor uuid,p_client text,p_message uuid,p_run uuid,p_command text,p_roles public.staff_role[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare source uuid; permit uuid;
begin
  delete from private.slack_proposal_permits where expires_at<=now();
  if p_run is null then
    select id into source from private.slack_messages where brewery_id=p_brewery and id=p_message;
    if not found then raise exception 'Unknown Slack message.' using errcode='MG404'; end if;
  else
    select id into source from private.slack_messages where brewery_id=p_brewery and run_id=p_run order by ts desc limit 1;
    if not found then raise exception 'Unknown Slack run.' using errcode='MG404'; end if;
  end if;
  insert into private.slack_proposal_permits(brewery_id,actor_id,client_id,message_id,command,roles)
    values(p_brewery,p_actor,p_client,source,p_command,p_roles) returning id into permit;
  return permit;
end $$;
revoke all on function public.prepare_slack_proposal(uuid,uuid,text,uuid,uuid,text,public.staff_role[]) from public,anon,authenticated;
grant execute on function public.prepare_slack_proposal(uuid,uuid,text,uuid,uuid,text,public.staff_role[]) to service_role;

-- The root and every stored reply must identify one person in one workspace.
-- Include handled history, not just the latest batch or the model's context.
create function private.slack_requester(p_brewery uuid,p_channel text,p_thread text)
returns table (user_id uuid, roles public.staff_role[], label text)
language sql stable set search_path = '' as $$
  select u.id,bu.roles,private.staff_identity_label(u.raw_user_meta_data->>'full_name',u.email::text,u.id)
  from private.slack_messages root
  join public.chat_installations i on i.brewery_id=root.brewery_id and i.external_installation_id=root.team_id
    and i.provider='slack' and i.state='active'
  join public.chat_user_links l on l.installation_id=i.id and l.external_user_id=root."user" and l.state='active'
  join public.brewery_users bu on bu.brewery_id=i.brewery_id and bu.user_id=l.user_id
  join auth.users u on u.id=bu.user_id
  where root.brewery_id=p_brewery and root.channel=p_channel and root.thread_ts=p_thread and root.ts=p_thread
    and not exists (select 1 from private.slack_messages m
      where m.brewery_id=p_brewery and m.channel=p_channel and m.thread_ts=p_thread
        and (m.team_id,m."user") is distinct from (root.team_id,root."user"));
$$;
revoke all on function private.slack_requester(uuid,text,text) from public,anon,authenticated,service_role;

drop function public.create_agent_proposal(uuid,text,jsonb,uuid);
create function public.create_agent_proposal(p_brewery uuid,p_command text,p_input jsonb,p_slack_message uuid default null,p_permit uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_client text := auth.jwt()->>'client_id'; v_row public.agent_proposals;
  dest text; root text; allowed public.staff_role[];
  requester uuid; requester_label text; reviewer uuid; agent_label text;
begin
  if v_client is null then raise exception 'only an agent proposes' using errcode='42501'; end if;
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  if octet_length(p_input::text) > 65536 then raise exception 'This proposed change is too large. Propose it in smaller parts.'; end if;
  if (select count(*) from public.agent_proposals
      where brewery_id=p_brewery and actor_id=auth.uid() and client_id=v_client
        and status='pending' and expires_at>now()) >= 50 then
    raise exception 'Too many changes are waiting for approval. Wait until the person decides some of them.';
  end if;
  if p_slack_message is not null then
    dest := private.slack_agent_channel(p_brewery);
    perform 1 from private.slack_bot_settings where brewery_id=p_brewery and channel=dest for update;
    if not found then raise exception 'Slack channel changed.' using errcode='MG409'; end if;
    select thread_ts into root from private.slack_messages
      where id=p_slack_message and brewery_id=p_brewery and channel=dest;
    if not found then raise exception 'Unknown Slack message.' using errcode='MG404'; end if;
    select client_name into agent_label from auth.oauth_clients where id::text=v_client;
    -- Existing callers without a server permit can only propose to their own Admin.
    if p_permit is not null then
      delete from private.slack_proposal_permits where id=p_permit and brewery_id=p_brewery
        and actor_id=auth.uid() and client_id=v_client and command=p_command and message_id=p_slack_message
        and expires_at>clock_timestamp() returning roles into allowed;
      if not found then raise insufficient_privilege; end if;
      select r.user_id,r.label,case when r.roles && allowed then r.user_id end
        into requester,requester_label,reviewer from private.slack_requester(p_brewery,dest,root) r;
    end if;
  end if;
  insert into public.agent_proposals(brewery_id,actor_id,client_id,command,input,slack_channel,slack_thread_ts,
      reviewer_id,slack_requester_id,slack_requester_name,slack_agent_name)
    values(p_brewery,auth.uid(),v_client,p_command,p_input,dest,root,reviewer,requester,requester_label,agent_label)
    returning * into v_row;
  return jsonb_build_object('id',v_row.id,'expiresAt',v_row.expires_at);
end $$;
revoke all on function public.create_agent_proposal(uuid,text,jsonb,uuid,uuid) from public,anon,service_role;
grant execute on function public.create_agent_proposal(uuid,text,jsonb,uuid,uuid) to authenticated;

-- Check the batch and reserve its proposal in the same transaction as before.
drop function public.slack_routine_step(uuid,uuid,text,text,text,jsonb);
create function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text,
  p_purpose text default null, p_command text default null, p_input jsonb default null, p_permit uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target jsonb := private.slack_routine_step(p_brewery,p_run,p_tool);
  proposal jsonb;
  dest text;
begin
  if p_tool in ('list_slack_messages','mark_slack_message_handled') then
    select r.channel into dest from private.slack_agent_runs r
    join private.slack_bot_settings s using (brewery_id,channel)
    where r.id=p_run and r.brewery_id=p_brewery
      and not r.events @> '[{"tool":"reply_in_slack_thread"}]'
      and case when p_tool='list_slack_messages' then
        s.replies_enabled and (select count(*) from jsonb_array_elements(r.events) e where e->>'tool'='list_slack_messages')=1
      else r.events @> '[{"indicatorRequested":true}]' end;
    if dest is null then return target; end if;
    if p_tool='list_slack_messages' then
      perform public.record_slack_run(p_run,'{"indicatorRequested":true}'::jsonb);
    end if;
    return target || jsonb_build_object('indicator',jsonb_build_object('channel',dest,'thread',target->>'thread'));
  end if;
  if p_tool in ('reply_in_slack_thread','react_to_slack_message','propose_command') and not exists (
    select 1 from private.slack_bot_settings where brewery_id=p_brewery and replies_enabled
  ) then
    raise exception 'Slack replies are off. No action taken.' using errcode='MG409';
  end if;
  if p_tool='reply_in_slack_thread' and (p_purpose is null or p_purpose not in ('proposal','clarify','confirm')
      or (p_purpose='proposal') <> (target->>'proposalId' is not null)) then
    raise exception 'Reply must match the proposal state. No reply sent.' using errcode='MG409';
  end if;
  if p_tool='propose_command' then
    proposal := public.create_agent_proposal(p_brewery,p_command,p_input,(target->>'messageId')::uuid,p_permit);
    perform public.record_slack_run(p_run,jsonb_build_object('proposalId',proposal->>'id'));
    return target || jsonb_build_object('proposal',proposal);
  end if;
  return target;
end $$;
revoke all on function public.slack_routine_step(uuid,uuid,text,text,text,jsonb,uuid) from public,anon,service_role;
grant execute on function public.slack_routine_step(uuid,uuid,text,text,text,jsonb,uuid) to authenticated;

create or replace function public.begin_agent_proposal(p_brewery uuid, p_proposal uuid, p_edits jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.agent_proposals;
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  update public.agent_proposals set status = 'approved', edits = p_edits, decided_at = now()
    where id = p_proposal and brewery_id = p_brewery and coalesce(reviewer_id,actor_id) = auth.uid()
      and status = 'pending' and expires_at > now()
    returning * into v_row;
  if not found then raise exception 'This proposal can no longer be approved.' using errcode = 'MG409'; end if;
  return jsonb_build_object('command', v_row.command, 'input', v_row.input || coalesce(v_row.edits, '{}'), 'requestId', v_row.request_id);
end $$;

create or replace function public.finish_agent_proposal(p_proposal uuid, p_status text, p_failure text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid;
begin
  update public.agent_proposals set status = p_status, failure = p_failure
    where id = p_proposal and coalesce(reviewer_id,actor_id) = auth.uid() and status = 'approved' and p_status in ('committed', 'failed')
    returning brewery_id into v_brewery;
  if not found then raise exception 'This proposal is not being approved.' using errcode = 'MG409'; end if;
  perform private.assert_staff(v_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
end $$;

create or replace function public.decline_agent_proposal(p_brewery uuid, p_proposal uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  update public.agent_proposals set status = 'declined', decided_at = now()
    where id = p_proposal and brewery_id = p_brewery and coalesce(reviewer_id,actor_id) = auth.uid()
      and status = 'pending' and expires_at > now();
  if not found then raise exception 'This proposal can no longer be declined.' using errcode = 'MG409'; end if;
end $$;
