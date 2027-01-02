-- #2782: Team hid an invitation once it expired, or listed it as if it still
-- worked. Both reads now say so, as list_customer_invitations does for buyers.
-- Their return types change, so each is dropped and recreated.

-- An expired invitation stays listed until an admin resends or cancels it;
-- accepted, cancelled and replaced ones have another state.
drop function public.list_pending_invitations(uuid);
create function public.list_pending_invitations(p_brewery uuid)
returns table(id uuid, email text, role public.staff_role, created_at timestamptz, expired boolean)
language sql stable security definer set search_path = '' as $$
  select i.id, i.email, i.role, i.created_at, i.consent_expires_at <= now()
    from private.invite_requests i
    where i.brewery_id = p_brewery and i.kind = 'staff'
      and i.state = 'pending_consent'
      and private.request_scope_allows(p_brewery)
      and exists (select 1 from public.brewery_users me where me.brewery_id = p_brewery and me.user_id = auth.uid()
                    and me.roles && private.invite_roles('staff'))
    order by i.created_at, i.id;
$$;
revoke all on function public.list_pending_invitations(uuid) from public, anon;
grant execute on function public.list_pending_invitations(uuid) to authenticated, service_role;

-- invited_at is when Auth last sent the email, so Resend moves it. The link in
-- that email lasts 24 hours (otp_expiry in supabase/config.toml). It is null
-- once the person has signed in: another brewery may have sent that email.
drop function public.list_team_members(uuid);
create function public.list_team_members(p_brewery uuid)
returns table(user_id uuid, email text, name text, roles public.staff_role[], created_at timestamptz, invited boolean,
  invited_at timestamptz, invite_expired boolean)
language sql stable security definer set search_path = '' as $$
  select bu.user_id, u.email::text,
    private.staff_identity_label(u.raw_user_meta_data->>'full_name',u.email::text,u.id),
    bu.roles, bu.created_at,
    u.invited_at is not null and u.last_sign_in_at is null,
    case when u.last_sign_in_at is null then u.invited_at end,
    u.invited_at is not null and u.last_sign_in_at is null and u.invited_at + interval '24 hours' <= now()
  from public.brewery_users bu
  join auth.users u on u.id = bu.user_id
  where bu.brewery_id = p_brewery
    and private.request_scope_allows(p_brewery)
    and exists (
      select 1 from public.brewery_users me
      where me.brewery_id = p_brewery and me.user_id = auth.uid()
        and me.roles && array['admin','sales','warehouse']::public.staff_role[]
    )
  order by u.email;
$$;
revoke all on function public.list_team_members(uuid) from public, anon;
grant execute on function public.list_team_members(uuid) to authenticated, service_role;
