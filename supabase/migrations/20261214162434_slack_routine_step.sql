-- Claude Code connections outlive individual Fire requests. Resolve every tool
-- against one live claim, not the connector owner's general Slack inbox.
create function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  dest text := private.slack_agent_channel(p_brewery);
  r private.slack_agent_runs;
  actor jsonb := jsonb_build_object('actorId',auth.uid(),'clientId',auth.jwt()->>'client_id');
  first_call jsonb;
  latest uuid;
  proposal uuid;
  proposed boolean;
  replied boolean;
  finish boolean := p_tool='mark_slack_message_handled';
begin
  if p_tool is null or p_tool not in ('list_slack_messages','find_operations','describe_operation','run_query',
      'propose_command','reply_in_slack_thread','react_to_slack_message','mark_slack_message_handled') then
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
  -- confirmed proposal IDs and reply timestamps, never the model.
  proposed := r.events @> '[{"tool":"propose_command"}]';
  replied := r.events @> '[{"tool":"reply_in_slack_thread"}]';
  select (e->>'proposalId')::uuid into proposal from jsonb_array_elements(r.events) e where e ? 'proposalId' limit 1;
  if (p_tool='propose_command' and (proposed or replied))
    or (p_tool='reply_in_slack_thread' and (replied or (proposed and proposal is null)))
    or (p_tool='react_to_slack_message' and r.events @> '[{"tool":"react_to_slack_message"}]')
    or (finish and r.events @> '[{"tool":"react_to_slack_message"}]' and not exists (select 1 from jsonb_array_elements(r.events) e where e ? 'emoji'))
    or (finish and (proposed or replied) and not exists (select 1 from jsonb_array_elements(r.events) e where e ? 'replyTs')) then
    raise exception 'Slack step already attempted or awaiting confirmation.' using errcode='MG409';
  end if;
  if finish then
    update private.slack_messages set handled_at=now() where run_id=p_run and brewery_id=p_brewery;
  end if;
  update private.slack_agent_runs set events=events || jsonb_build_array(actor || jsonb_build_object('tool',p_tool)),
    status=case when finish then 'completed' else status end,
    finished_at=case when finish then now() end where id=p_run;
  return jsonb_build_object('messageId',latest,'thread',r.thread_ts,'proposalId',proposal)
    || case when p_tool='list_slack_messages' then jsonb_build_object('messages',r.messages) else '{}'::jsonb end;
end $$;
revoke all on function public.slack_routine_step(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.slack_routine_step(uuid,uuid,text) to authenticated;
