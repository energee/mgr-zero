-- A reply switch turned off mid-run must block new effects, not cleanup of
-- a status already requested. Never send a clear for a read-only batch.
create or replace function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text,
  p_purpose text default null, p_command text default null, p_input jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target jsonb := private.slack_routine_step(p_brewery,p_run,p_tool);
  proposal jsonb;
  dest text;
begin
  -- The private guard holds the settings and run locks until this RPC returns.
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
    proposal := public.create_agent_proposal(p_brewery,p_command,p_input,(target->>'messageId')::uuid);
    perform public.record_slack_run(p_run,jsonb_build_object('proposalId',proposal->>'id'));
    return target || jsonb_build_object('proposal',proposal);
  end if;
  return target;
end $$;
