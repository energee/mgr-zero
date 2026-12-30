-- #2742: one buyer often orders for several customers. Only one open invitation
-- per email was allowed in a brewery, so the second customer had to wait for the
-- first to be accepted. That rule is needed only while an account is being
-- created: two live requests could race to create it. An invitation waiting for
-- consent creates nothing, so it is now one per email and target. A target is a
-- customer, or the staff, which has no customer_id (hence nulls not distinct).
drop index private.invite_requests_open_email_idx;
create unique index invite_requests_open_email_idx on private.invite_requests (brewery_id, email)
  where state in ('pending_auth','pending_membership');
create unique index invite_requests_open_consent_idx on private.invite_requests (brewery_id, email, kind, customer_id)
  nulls not distinct where state = 'pending_consent';

-- As before, except that:
--   * an open invitation to the same target is refused in words that say where to find it;
--   * a new invitation closes only its own target's expired one, so Team and the
--     other customers keep theirs until someone resends or cancels it;
--   * an email whose first invitation is unfinished is still refused.
create or replace function public.claim_invite_request(p_brewery uuid, p_email text, p_kind text,
  p_role public.staff_role, p_customer uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row private.invite_requests; v_email text := lower(btrim(p_email)); v_user uuid;
  v_constraint text;
begin
  if p_kind is null or p_kind not in ('staff','customer') or
    (p_kind = 'staff' and (p_role is null or p_customer is not null)) or
    (p_kind = 'customer' and (p_role is not null or p_customer is null)) or
    v_email is null or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    then raise exception 'invalid invitation'; end if;
  perform private.lock_staff_permission(p_brewery, private.invite_roles(p_kind));
  if p_kind = 'customer' and not exists (select 1 from public.customers where id = p_customer and brewery_id = p_brewery) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  v_replay := private.claim_command_request(p_brewery,
    case when p_kind = 'staff' then 'invite_staff' else 'invite_customer_user' end, p_request_id,
    jsonb_build_object('email', v_email, 'role', p_role, 'customer', p_customer));
  if v_replay is null then
    select id into v_user from auth.users where lower(email) = v_email;
    if v_user is not null and ((p_kind = 'staff' and exists (select 1 from public.brewery_users where brewery_id = p_brewery and user_id = v_user))
      or (p_kind = 'customer' and exists (select 1 from public.customer_users where customer_id = p_customer and user_id = v_user))) then
      raise exception 'membership already exists' using errcode = 'MG409';
    end if;
    update private.invite_requests set state = 'failed', last_error = 'Consent invitation expired'
      where brewery_id = p_brewery and email = v_email and kind = p_kind and customer_id is not distinct from p_customer
        and state = 'pending_consent' and consent_expires_at <= now();
    update private.invite_requests set state = 'failed', last_error = 'Invitation expired before Auth; replaced by a new request'
      where brewery_id = p_brewery and email = v_email and state = 'pending_auth'
        and created_at < now() - interval '15 minutes';
    -- The person can have a sign-in before their first invitation finishes; the index
    -- below no longer sees that pair, because the new row would wait for consent.
    if v_user is not null and exists (select 1 from private.invite_requests
        where brewery_id = p_brewery and email = v_email and state in ('pending_auth','pending_membership')) then
      raise exception 'invitation already requested' using errcode = 'MG409';
    end if;
    begin
      insert into private.invite_requests(brewery_id, actor_id, email, role, customer_id, kind, request_id, auth_user_id, state, consent_expires_at)
      values(p_brewery, auth.uid(), v_email, p_role, p_customer, p_kind, p_request_id, v_user,
        case when v_user is null then 'pending_auth' else 'pending_consent' end,
        case when v_user is not null then now() + interval '7 days' end) returning * into v_row;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'invite_requests_open_consent_idx' then
        raise exception 'This person already has an open invitation. Resend or cancel it on %.',
          case when p_kind = 'staff' then 'Team' else 'the customer''s page' end using errcode = 'MG409';
      end if;
      raise exception 'invitation already requested' using errcode = 'MG409';
    end;
    perform private.complete_command_request(p_request_id, jsonb_build_object('inviteId', v_row.id));
  else
    select * into v_row from private.invite_requests where id = (v_replay->>'inviteId')::uuid and actor_id = auth.uid();
  end if;
  return jsonb_build_object('id', v_row.id, 'email', v_row.email, 'authToken', v_row.auth_token,
    'userId', v_row.auth_user_id, 'state', v_row.state);
end $$;
