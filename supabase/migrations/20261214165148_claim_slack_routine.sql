-- Fire returns before the session ends. If a follow-up is ready but its
-- predecessor is still running, keep its wakeup until that lease expires.
create function public.claim_slack_routine(p_brewery uuid, p_thread text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  batch jsonb := public.claim_slack_run(p_brewery,p_thread);
  deadline timestamptz;
begin
  if batch is not null then return jsonb_build_object('id',batch->>'id'); end if;
  -- Recovery scans must never wait on one thread. Only a webhook or a
  -- completion wakeup for this specific thread can wait for its predecessor.
  if p_thread is null then return null; end if;
  select r.created_at + interval '3 minutes' into deadline
  from private.slack_bot_settings s
  join private.slack_agent_runs r using (brewery_id,channel)
  where s.brewery_id=p_brewery and s.agent_enabled and r.status='running' and r.thread_ts=p_thread
    and (select max(m.created_at) from private.slack_messages m
      where m.brewery_id=s.brewery_id and m.channel=s.channel and m.thread_ts=p_thread and m.queued)
      <= clock_timestamp() - interval '30 seconds';
  if not found then return null; end if;
  return jsonb_build_object('waitMs', greatest(1,ceil(extract(epoch from (deadline-clock_timestamp()))*1000)));
end $$;
revoke all on function public.claim_slack_routine(uuid,text) from public,anon,authenticated;
grant execute on function public.claim_slack_routine(uuid,text) to service_role;
