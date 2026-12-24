-- Tell a Slack thread what a person decided about a proposal announced there.
-- Expired proposals are deleted after 90 days; the post receipt outlives them.
-- An outcome keeps the announcement's actor and client, though no agent wrote it.
alter table private.slack_posts add column proposal_id uuid references public.agent_proposals(id) on delete set null,
  add column outcome boolean not null default false;
create index slack_posts_by_proposal on private.slack_posts(proposal_id) where proposal_id is not null;

-- As before, but the post records the proposal it announces, and an outcome does
-- not use up the 30 seconds between agent replies.
create or replace function public.reserve_slack_post(p_brewery uuid,p_message uuid,p_text text,p_reaction boolean,p_proposal uuid default null)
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
      and thread_ts=m.thread_ts and not reaction and not outcome and created_at>clock_timestamp()-interval '30 seconds')
    then raise exception 'Wait 30 seconds between replies in this thread.' using errcode='MG409'; end if;
  insert into private.slack_posts(brewery_id,actor_id,client_id,channel,thread_ts,message_id,text,reaction,proposal_id)
    values(p_brewery,auth.uid(),auth.jwt()->>'client_id',dest,m.thread_ts,m.id,p_text,p_reaction,p_proposal) returning id into post_id;
  return jsonb_build_object('id',post_id,'channel',dest,'thread',m.thread_ts,'ts',m.ts);
end $$;

-- Reuse the words the thread already saw, so an outcome shares nothing new. Keep
-- only the first sentence: a later one names next steps, not this change. A
-- period after fewer than four letters is an abbreviation, like Mt. Hood. No
-- row means nothing to say: never announced, replies off or channel changed. Only
-- a confirmed post counts. An agent can call reserve_slack_post directly with text
-- MGR never checked, but only MGR's server can record a Slack timestamp.
create function public.reserve_slack_outcome(p_proposal uuid,p_lead text) returns jsonb
language sql security definer set search_path = '' as $$
  insert into private.slack_posts(brewery_id,actor_id,client_id,channel,thread_ts,message_id,text,reaction,proposal_id,outcome)
  select brewery_id,actor_id,client_id,channel,thread_ts,message_id,p_lead || ': ' || change || '.',false,proposal_id,true
  from (
    select p.*,regexp_replace(substring(p.text from '^I proposed (.+)\. It needs approval in MGR\.$'),'([[:alpha:]]{4}|[[:digit:]])\. [[:upper:][:digit:]].*$','\1') as change
    from private.slack_posts p
    join private.slack_bot_settings s on s.brewery_id=p.brewery_id and s.channel=p.channel and s.replies_enabled
    where p.proposal_id=p_proposal and not p.outcome and p.ts is not null
    order by p.created_at desc limit 1
  ) announced
  where change is not null
  returning jsonb_build_object('id',id,'channel',channel,'thread',thread_ts,'text',text)
$$;
revoke all on function public.reserve_slack_outcome(uuid,text) from public,anon,authenticated;
grant execute on function public.reserve_slack_outcome(uuid,text) to service_role;
