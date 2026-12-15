-- Keep the reservation, permission checks and proposal in one transaction.
-- A refused request must not use up a run's one proposal, reply or reaction.
alter function public.slack_routine_step(uuid,uuid,text) set schema private;
revoke all on function private.slack_routine_step(uuid,uuid,text) from public,anon,authenticated,service_role;

create function public.slack_routine_step(p_brewery uuid, p_run uuid, p_tool text,
  p_purpose text default null, p_command text default null, p_input jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target jsonb := private.slack_routine_step(p_brewery,p_run,p_tool);
  proposal jsonb;
begin
  -- The private guard holds the settings and run locks until this RPC returns.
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
revoke all on function public.slack_routine_step(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.slack_routine_step(uuid,uuid,text,text,text,jsonb) to authenticated;
