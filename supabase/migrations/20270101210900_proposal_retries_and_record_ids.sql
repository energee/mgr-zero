-- Two gaps an outside agent hits after it proposes a change:
-- 1. Proposing the same change again, as after a timeout, added a second card to approve.
-- 2. A committed proposal did not say which records it made, so the agent had to search for them.

-- Same signature, so its grants stay.
create or replace function public.create_agent_proposal(p_brewery uuid,p_command text,p_input jsonb,p_slack_message uuid default null,p_permit uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_client text := auth.jwt()->>'client_id'; v_row public.agent_proposals;
  dest text; root text; allowed public.staff_role[];
  requester uuid; requester_label text; reviewer uuid; agent_label text;
begin
  if v_client is null then raise exception 'only an agent proposes' using errcode='42501'; end if;
  perform private.assert_staff(p_brewery, enum_range(null::public.staff_role));
  if octet_length(p_input::text) > 65536 then raise exception 'This proposed change is too large. Propose it in smaller parts.'; end if;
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
  -- An agent that lost the answer proposes again. Hand back the card still waiting, so the person is
  -- not shown two and does not approve both. The lock makes two simultaneous calls take turns. A card about
  -- to lapse gets a successor: it could expire before the agent's reply reaches the person.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    concat_ws('|','agent_proposal',p_brewery,auth.uid(),v_client,p_command,p_input),0));
  select * into v_row from public.agent_proposals
    where brewery_id=p_brewery and actor_id=auth.uid() and client_id=v_client
      and command=p_command and input=p_input and status='pending' and expires_at>now()+interval '5 minutes'
      and slack_channel is not distinct from dest and slack_thread_ts is not distinct from root
      and coalesce(reviewer_id,actor_id)=coalesce(reviewer,auth.uid())
    order by created_at limit 1;
  if found then return jsonb_build_object('id',v_row.id,'expiresAt',v_row.expires_at,'alreadyWaiting',true); end if;
  if (select count(*) from public.agent_proposals
      where brewery_id=p_brewery and actor_id=auth.uid() and client_id=v_client
        and status='pending' and expires_at>now()) >= 50 then
    raise exception 'Too many changes are waiting for approval. Wait until the person decides some of them.';
  end if;
  insert into public.agent_proposals(brewery_id,actor_id,client_id,command,input,slack_channel,slack_thread_ts,
      reviewer_id,slack_requester_id,slack_requester_name,slack_agent_name)
    values(p_brewery,auth.uid(),v_client,p_command,p_input,dest,root,reviewer,requester,requester_label,agent_label)
    returning * into v_row;
  return jsonb_build_object('id',v_row.id,'expiresAt',v_row.expires_at);
end $$;

-- Only ids: the reviewer of a Slack proposal may see more than the agent's own person, so the rest of a
-- command's result is not kept.
alter table public.agent_proposals add column record_ids jsonb check (jsonb_typeof(record_ids) in ('object', 'array'));

drop function public.finish_agent_proposal(uuid, text, text);
create function public.finish_agent_proposal(p_proposal uuid, p_status text, p_failure text default null, p_record_ids jsonb default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid;
begin
  update public.agent_proposals set status = p_status, failure = p_failure, record_ids = p_record_ids
    where id = p_proposal and coalesce(reviewer_id,actor_id) = auth.uid() and status = 'approved' and p_status in ('committed', 'failed')
    returning brewery_id into v_brewery;
  if not found then raise exception 'This proposal is not being approved.' using errcode = 'MG409'; end if;
  perform private.assert_staff(v_brewery, enum_range(null::public.staff_role));
end $$;
revoke all on function public.finish_agent_proposal(uuid, text, text, jsonb) from public, anon, service_role;
grant execute on function public.finish_agent_proposal(uuid, text, text, jsonb) to authenticated;
