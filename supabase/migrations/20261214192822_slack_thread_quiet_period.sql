-- Both the claim and the wakeup behind a busy routine use the latest queued
-- message. The separate 30-second post limit in reserve_slack_post stays put.
create or replace function public.claim_slack_run(p_brewery uuid,p_thread text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare dest text; root text; batch jsonb; run uuid; replies boolean;
begin
  select channel,replies_enabled into dest,replies from private.slack_bot_settings where brewery_id=p_brewery and agent_enabled for update;
  if not found then return null; end if;
  update private.slack_agent_runs set status='failed',finished_at=now() where brewery_id=p_brewery and status='running' and created_at<now()-interval '3 minutes';
  select m.thread_ts into root from private.slack_messages m where m.brewery_id=p_brewery and m.channel=dest and m.queued
    and (p_thread is null or m.thread_ts=p_thread)
    and not exists (select 1 from private.slack_agent_runs r where r.brewery_id=p_brewery and r.channel=dest and r.thread_ts=m.thread_ts and r.status='running')
    group by m.thread_ts having max(m.created_at)<=clock_timestamp()-interval '10 seconds' order by max(m.created_at) limit 1;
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
  return jsonb_build_object('id',run,'messages',batch)
    || case when replies then jsonb_build_object('indicator',jsonb_build_object('channel',dest,'thread',root)) else '{}'::jsonb end;
end $$;

create or replace function public.claim_slack_routine(p_brewery uuid, p_thread text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  batch jsonb := public.claim_slack_run(p_brewery,p_thread);
  deadline timestamptz;
begin
  if batch is not null then return jsonb_build_object('id',batch->>'id'); end if;
  if p_thread is null then return null; end if;
  select r.created_at + interval '3 minutes' into deadline
  from private.slack_bot_settings s
  join private.slack_agent_runs r using (brewery_id,channel)
  where s.brewery_id=p_brewery and s.agent_enabled and r.status='running' and r.thread_ts=p_thread
    and (select max(m.created_at) from private.slack_messages m
      where m.brewery_id=s.brewery_id and m.channel=s.channel and m.thread_ts=p_thread and m.queued)
      <= clock_timestamp() - interval '10 seconds';
  if not found then return null; end if;
  return jsonb_build_object('waitMs', greatest(1,ceil(extract(epoch from (deadline-clock_timestamp()))*1000)));
end $$;

-- The routine may outlive the trigger. Return the saved channel only on its
-- first authorized read and when finishing without a reply. Slack clears the
-- indicator on a post. Never restart it on a second read or after a reply.
create or replace function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text,
  p_purpose text default null, p_command text default null, p_input jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target jsonb := private.slack_routine_step(p_brewery,p_run,p_tool);
  proposal jsonb;
  dest text;
begin
  -- The private guard holds the settings and run locks until this RPC returns.
  if p_tool in ('find_operations','describe_operation','run_query') then return target; end if;
  select channel into dest from private.slack_bot_settings where brewery_id=p_brewery and replies_enabled;
  if p_tool in ('reply_in_slack_thread','react_to_slack_message','propose_command') and dest is null then
    raise exception 'Slack replies are off. No action taken.' using errcode='MG409';
  end if;
  if p_tool='reply_in_slack_thread' and (p_purpose is null or p_purpose not in ('proposal','clarify','confirm')
      or (p_purpose='proposal') <> (target->>'proposalId' is not null)) then
    raise exception 'Reply must match the proposal state. No reply sent.' using errcode='MG409';
  end if;
  if p_tool='propose_command' then
    proposal := public.create_agent_proposal(p_brewery,p_command,p_input,(target->>'messageId')::uuid);
    perform public.record_slack_run(p_run,jsonb_build_object('proposalId',proposal->>'id'));
    return target || jsonb_build_object('proposal',proposal);
  end if;
  if dest is not null and p_tool in ('list_slack_messages','mark_slack_message_handled') and exists (
    select 1 from private.slack_agent_runs r where r.id=p_run and r.brewery_id=p_brewery
      and not r.events @> '[{"tool":"reply_in_slack_thread"}]'
      and r.events @> '[{"tool":"list_slack_messages"}]'
      and (p_tool='mark_slack_message_handled' or
        (select count(*) from jsonb_array_elements(r.events) e where e->>'tool'='list_slack_messages')=1)
  ) then
    return target || jsonb_build_object('indicator',jsonb_build_object('channel',dest,'thread',target->>'thread'));
  end if;
  return target;
end $$;
