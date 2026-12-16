-- A feature request is a third one-per-run effect beside the proposal and the
-- reply. The intent is recorded before GitHub is called, so a lost answer is
-- never replayed. Only the service writes the confirmed issue number. A filed
-- issue, like a proposal, needs its reply before the batch can finish.
-- The issue is public, so a run that has read MGR data cannot file one: text
-- planted in a record must not be able to steer that data into the issue.
create or replace function private.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  dest text := private.slack_agent_channel(p_brewery);
  r private.slack_agent_runs;
  actor jsonb := jsonb_build_object('actorId',auth.uid(),'clientId',auth.jwt()->>'client_id');
  first_call jsonb;
  latest uuid;
  proposal uuid;
  feature integer;
  proposed boolean;
  replied boolean;
  requested boolean;
  finish boolean := p_tool='mark_slack_message_handled';
begin
  if p_tool is null or p_tool not in ('list_slack_messages','find_operations','describe_operation','run_query',
      'propose_command','request_feature','reply_in_slack_thread','react_to_slack_message','mark_slack_message_handled') then
    raise insufficient_privilege;
  end if;

  -- Keep the same lock order as settings and claim_slack_run.
  perform 1 from private.slack_bot_settings where brewery_id=p_brewery and channel=dest and agent_enabled for update;
  if not found then raise exception 'Automatic Slack work is off.' using errcode='MG409'; end if;
  select * into r from private.slack_agent_runs where id=p_run and brewery_id=p_brewery and channel=dest for update;
  if not found then raise exception 'Unknown Slack run.' using errcode='MG404'; end if;
  if r.status<>'running' or r.created_at<=clock_timestamp()-interval '3 minutes'
    or not r.events @> '[{"provider":"routine"}]' then
    raise exception 'Inactive Slack routine.' using errcode='MG409';
  end if;
  select e into first_call from jsonb_array_elements(r.events) e where e ? 'tool' limit 1;
  if first_call is not null and not first_call @> actor then raise insufficient_privilege; end if;

  perform 1 from private.slack_messages where run_id=p_run and brewery_id=p_brewery for update;
  if not found or exists (select 1 from private.slack_messages where run_id=p_run and handled_at is not null) then
    raise exception 'This batch has already been handled.' using errcode='MG409';
  end if;
  select id into latest from private.slack_messages where run_id=p_run and brewery_id=p_brewery order by ts desc limit 1;

  -- Intent is durable before any external effect. Only the service writes
  -- confirmed proposal IDs, issue numbers and reply timestamps, never the model.
  proposed := r.events @> '[{"tool":"propose_command"}]';
  replied := r.events @> '[{"tool":"reply_in_slack_thread"}]';
  requested := r.events @> '[{"tool":"request_feature"}]';
  select (e->>'proposalId')::uuid into proposal from jsonb_array_elements(r.events) e where e ? 'proposalId' limit 1;
  select (e->>'featureIssue')::integer into feature from jsonb_array_elements(r.events) e where e ? 'featureIssue' limit 1;
  if p_tool='request_feature' and r.events @> '[{"tool":"run_query"}]' then
    raise exception 'A feature request cannot follow a query in the same run. No request filed.' using errcode='MG409';
  end if;
  if (p_tool in ('propose_command','request_feature') and (proposed or requested or replied))
    or (p_tool='reply_in_slack_thread' and (replied or (proposed and proposal is null)))
    or (p_tool='react_to_slack_message' and r.events @> '[{"tool":"react_to_slack_message"}]')
    or (finish and r.events @> '[{"tool":"react_to_slack_message"}]' and not exists (select 1 from jsonb_array_elements(r.events) e where e ? 'emoji'))
    or (finish and (proposed or replied or feature is not null) and not exists (select 1 from jsonb_array_elements(r.events) e where e ? 'replyTs')) then
    raise exception 'Slack step already attempted or awaiting confirmation.' using errcode='MG409';
  end if;
  if finish then
    update private.slack_messages set handled_at=now() where run_id=p_run and brewery_id=p_brewery;
  end if;
  update private.slack_agent_runs set events=events || jsonb_build_array(actor || jsonb_build_object('tool',p_tool)),
    status=case when finish then 'completed' else status end,
    finished_at=case when finish then now() end where id=p_run;
  return jsonb_build_object('messageId',latest,'thread',r.thread_ts,'proposalId',proposal,'featureIssue',feature)
    || case when p_tool='list_slack_messages' then jsonb_build_object('messages',r.messages) else '{}'::jsonb end;
end $$;

-- A reply may say "logged" only after the service recorded an issue number,
-- the same way it may say "proposed" only after a proposal exists.
create or replace function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text,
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
  if p_tool in ('reply_in_slack_thread','react_to_slack_message','propose_command','request_feature') and not exists (
    select 1 from private.slack_bot_settings where brewery_id=p_brewery and replies_enabled
  ) then
    raise exception 'Slack replies are off. No action taken.' using errcode='MG409';
  end if;
  if p_tool='reply_in_slack_thread' and (p_purpose is null or p_purpose not in ('proposal','clarify','confirm','feature')
      or (p_purpose='proposal') <> (target->>'proposalId' is not null)
      or (p_purpose='feature') <> (target->>'featureIssue' is not null)) then
    raise exception 'Reply must match the proposal or feature request state. No reply sent.' using errcode='MG409';
  end if;
  if p_tool='propose_command' then
    proposal := public.create_agent_proposal(p_brewery,p_command,p_input,(target->>'messageId')::uuid,p_permit);
    perform public.record_slack_run(p_run,jsonb_build_object('proposalId',proposal->>'id'));
    return target || jsonb_build_object('proposal',proposal);
  end if;
  return target;
end $$;
