-- Staff could not see that a buyer had been invited and had not joined yet. A
-- new sign-in could not be invited again, so its expired link was a dead end.
-- This lists one customer's open invitations, of both kinds:
--   * A new sign-in. invite_customer_user adds the membership as soon as Auth
--     sends the email, so the buyer is already in customer_users. "Invited and
--     never signed in" tells them from a buyer who joined, as list_team_members
--     does. The emailed link lasts 24 hours (otp_expiry in supabase/config.toml).
--   * An existing sign-in, which gets no email and accepts within seven days.
-- user_id is set on the first kind and invite_id on the second; each names the
-- record to resend or cancel. Admin and Sales read it, like list_customer_users.
create function public.list_customer_invitations(p_brewery uuid, p_customer uuid)
returns table(user_id uuid, invite_id uuid, email text, sent_at timestamptz, expired boolean)
language sql stable security definer set search_path = '' as $$
  select i.user_id, i.invite_id, i.email, i.sent_at, i.expired from (
    select cu.user_id, null::uuid as invite_id, u.email::text as email, u.invited_at as sent_at,
      u.invited_at + interval '24 hours' <= now() as expired
    from public.customer_users cu join auth.users u on u.id = cu.user_id
    where cu.customer_id = p_customer and u.invited_at is not null and u.last_sign_in_at is null
    union all
    select null, r.id, r.email, r.created_at, r.consent_expires_at <= now()
    from private.invite_requests r
    where r.brewery_id = p_brewery and r.customer_id = p_customer and r.kind = 'customer' and r.state = 'pending_consent'
  ) i
  where exists (select 1 from public.customers c where c.id = p_customer and c.brewery_id = p_brewery)
    and private.request_scope_allows(p_brewery)
    and exists (select 1 from public.brewery_users me where me.brewery_id = p_brewery and me.user_id = auth.uid()
                  and me.roles && private.invite_roles('customer'))
  order by i.email, i.sent_at;
$$;
revoke all on function public.list_customer_invitations(uuid, uuid) from public, anon;
grant execute on function public.list_customer_invitations(uuid, uuid) to authenticated;
