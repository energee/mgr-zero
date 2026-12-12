-- Agent proposals, hardened after the 2026-12-11 security review:
-- 1. decided_at records when the person approved or declined. Only begin and
--    decline set it; table writes stay revoked, so no caller can set it.
-- 2. begin, decline and finish also require current staff membership of the
--    proposal's brewery, as create does. Decline now takes the brewery, as begin
--    does, and refuses an expired proposal.
-- 3. An agent token reads only the proposals its own client made; a person's
--    session still reads all of theirs.
-- 4. create caps one agent's waiting proposals per brewery, and its input size.
-- docs/plans/agent-access.md, Phase 3.
alter table public.agent_proposals add column decided_at timestamptz;

alter policy actor_read on public.agent_proposals
  using (actor_id = (select auth.uid()) and brewery_id in (select public.my_brewery_ids())
    and ((select auth.jwt() ->> 'client_id') is null or client_id = (select auth.jwt() ->> 'client_id')));

create or replace function public.create_agent_proposal(p_brewery uuid, p_command text, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_client text := auth.jwt() ->> 'client_id'; v_row public.agent_proposals;
  -- A person reads every waiting card, so more than this buries the real ones.
  c_max_waiting constant integer := 50;
  -- A card a person can check is far smaller; bulk work such as a large CSV
  -- import is the person's own upload, not an agent's proposal.
  c_max_input_bytes constant integer := 65536;
begin
  if v_client is null then raise exception 'only an agent proposes' using errcode = '42501'; end if;
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  if octet_length(p_input::text) > c_max_input_bytes then
    raise exception 'This proposed change is too large. Propose it in smaller parts.';
  end if;
  -- Two concurrent calls can both pass this count; the cap is a brake, not a quota.
  if (select count(*) from public.agent_proposals
      where brewery_id = p_brewery and actor_id = auth.uid() and client_id = v_client
        and status = 'pending' and expires_at > now()) >= c_max_waiting then
    raise exception 'Too many changes are waiting for approval. Wait until the person decides some of them.';
  end if;
  insert into public.agent_proposals (brewery_id, actor_id, client_id, command, input)
    values (p_brewery, auth.uid(), v_client, p_command, p_input) returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'expiresAt', v_row.expires_at);
end $$;

-- pending to approved is the one atomic step, so two approvals cannot both run it.
-- The brewery must match, because the command runs in the person's active brewery.
create or replace function public.begin_agent_proposal(p_brewery uuid, p_proposal uuid, p_edits jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.agent_proposals;
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  update public.agent_proposals set status = 'approved', edits = p_edits, decided_at = now()
    where id = p_proposal and brewery_id = p_brewery and actor_id = auth.uid()
      and status = 'pending' and expires_at > now()
    returning * into v_row;
  if not found then raise exception 'This proposal can no longer be approved.' using errcode = 'MG409'; end if;
  return jsonb_build_object('command', v_row.command, 'input', v_row.input || coalesce(v_row.edits, '{}'), 'requestId', v_row.request_id);
end $$;

-- decided_at stays the approval time: finishing records the command's outcome.
-- The membership check follows the update because only the row names the
-- brewery; its refusal rolls the update back.
create or replace function public.finish_agent_proposal(p_proposal uuid, p_status text, p_failure text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_brewery uuid;
begin
  update public.agent_proposals set status = p_status, failure = p_failure
    where id = p_proposal and actor_id = auth.uid() and status = 'approved' and p_status in ('committed', 'failed')
    returning brewery_id into v_brewery;
  if not found then raise exception 'This proposal is not being approved.' using errcode = 'MG409'; end if;
  perform private.assert_staff(v_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
end $$;

drop function public.decline_agent_proposal(uuid);

create function public.decline_agent_proposal(p_brewery uuid, p_proposal uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_staff(p_brewery, array['admin','sales','warehouse','brewer','taproom']::public.staff_role[]);
  update public.agent_proposals set status = 'declined', decided_at = now()
    where id = p_proposal and brewery_id = p_brewery and actor_id = auth.uid()
      and status = 'pending' and expires_at > now();
  if not found then raise exception 'This proposal can no longer be declined.' using errcode = 'MG409'; end if;
end $$;

revoke all on function public.decline_agent_proposal(uuid, uuid) from public, anon;
grant execute on function public.decline_agent_proposal(uuid, uuid) to authenticated;
