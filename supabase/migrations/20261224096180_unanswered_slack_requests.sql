-- A Slack request whose Claude run was refused or never finished left the queue
-- with no reply, and nothing in MGR said so.

-- MGR writes some posts itself with no agent behind them. No actor means MGR.
alter table private.slack_posts alter column actor_id drop not null, alter column client_id drop not null;

-- Threads with a request nobody answered. A run is over after 3 minutes, when
-- slack_routine_step stops accepting it. That holds even if no later claim has
-- marked it failed yet, or if turning the agent off cancelled it after that.
-- A queued message counts after an hour, once the hourly recovery job has had
-- its turn. An answer is a confirmed agent reply or check mark on that message
-- or a later one: eyes only say it was seen, and an outcome post is MGR's own.
create function private.unanswered_slack_requests(p_brewery uuid, p_window interval)
returns table(thread text, asked_at timestamptz) language sql stable set search_path = '' as $$
  select m.thread_ts, max(m.created_at)
  from private.slack_messages m
  join private.slack_bot_settings s on s.brewery_id=m.brewery_id and s.channel=m.channel
  left join private.slack_agent_runs r on r.id=m.run_id
  where m.brewery_id=p_brewery and m.handled_at is null and m.created_at>now()-p_window
    and case when m.queued then m.created_at<now()-interval '1 hour'
      else r.status='failed' or (r.status<>'completed' and coalesce(r.finished_at,now())>r.created_at+interval '3 minutes') end
    and not exists (
      select 1 from private.slack_posts p join private.slack_messages answered on answered.id=p.message_id
      where p.brewery_id=m.brewery_id and p.channel=m.channel and p.thread_ts=m.thread_ts
        and p.ts is not null and not p.outcome and not (p.reaction and p.text='eyes') and answered.ts>=m.ts)
  group by m.thread_ts
$$;
revoke all on function private.unanswered_slack_requests(uuid,interval) from public,anon,authenticated,service_role;

-- As before, plus the threads an Admin should open. No Slack text leaves here.
create or replace function public.get_slack_bot_settings(p_brewery uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.slack_bot_settings;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  select * into s from private.slack_bot_settings where brewery_id = p_brewery;
  return jsonb_build_object('channel',s.channel,'repliesEnabled',coalesce(s.replies_enabled,false),'agentEnabled',coalesce(s.agent_enabled,false),
    'unanswered',(select coalesce(jsonb_agg(jsonb_build_object('thread',u.thread,'askedAt',u.asked_at) order by u.asked_at desc),'[]')
      from private.unanswered_slack_requests(p_brewery,interval '7 days') u));
end $$;

-- For the hourly job's status. One day, so its alert closes by itself. 0 while
-- replies are off: Claude then leaves requests for a person, so none is a fault.
create function public.count_unanswered_slack_requests(p_brewery uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from private.unanswered_slack_requests(p_brewery,interval '24 hours')
  where exists (select 1 from private.slack_bot_settings where brewery_id=p_brewery and replies_enabled)
$$;

-- MGR's own line in the thread of a run that failed. No row means replies are
-- off or the channel changed. Marked as an outcome, so it is no agent's reply.
create function public.reserve_slack_run_notice(p_run uuid, p_text text) returns jsonb
language sql security definer set search_path = '' as $$
  insert into private.slack_posts(brewery_id,channel,thread_ts,message_id,text,reaction,outcome)
  select r.brewery_id,r.channel,r.thread_ts,m.id,p_text,false,true
  from private.slack_agent_runs r
  join private.slack_bot_settings s on s.brewery_id=r.brewery_id and s.channel=r.channel and s.replies_enabled
  join private.slack_messages m on m.run_id=r.id and m.brewery_id=r.brewery_id
  where r.id=p_run and r.status='failed'
  order by m.ts desc limit 1
  returning jsonb_build_object('id',id,'channel',channel,'thread',thread_ts)
$$;

revoke all on function public.count_unanswered_slack_requests(uuid),public.reserve_slack_run_notice(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.count_unanswered_slack_requests(uuid),public.reserve_slack_run_notice(uuid,text) to service_role;
