-- A person may fix an agent's proposed values before approving it. `input` stays
-- what the agent sent; `edits` holds the top-level fields the person changed, and
-- the command runs with input || edits. Null means approved as proposed.
-- approve_agent_proposal checks the edits against the command before calling this,
-- so a bad edit leaves the proposal pending. A person calling this directly gains
-- nothing: they could run the same command with any input themselves, and an agent
-- token is refused by refuse_agent_token.
alter table public.agent_proposals add column edits jsonb
  check (edits is null or jsonb_typeof(edits) = 'object');

drop function public.begin_agent_proposal(uuid, uuid);

-- pending to approved is the one atomic step, so two approvals cannot both run it.
-- The brewery must match, because the command runs in the person's active brewery.
create function public.begin_agent_proposal(p_brewery uuid, p_proposal uuid, p_edits jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.agent_proposals;
begin
  update public.agent_proposals set status = 'approved', edits = p_edits
    where id = p_proposal and brewery_id = p_brewery and actor_id = auth.uid()
      and status = 'pending' and expires_at > now()
    returning * into v_row;
  if not found then raise exception 'This proposal can no longer be approved.' using errcode = 'MG409'; end if;
  return jsonb_build_object('command', v_row.command, 'input', v_row.input || coalesce(v_row.edits, '{}'), 'requestId', v_row.request_id);
end $$;

revoke all on function public.begin_agent_proposal(uuid, uuid, jsonb) from public, anon;
grant execute on function public.begin_agent_proposal(uuid, uuid, jsonb) to authenticated;
