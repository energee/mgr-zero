-- First-run is available to every staff role, but the roster is not.
-- staff_roles checks both membership and request scope. Match list_team_members'
-- pending predicate and stop as soon as a second joined member exists.
create function public.has_joined_staff(p_brewery uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.staff_roles(p_brewery) is not null and exists (
    select 1
    from public.brewery_users bu
    join auth.users u on u.id = bu.user_id
    where bu.brewery_id = p_brewery
      and not (u.invited_at is not null and u.last_sign_in_at is null)
    offset 1
  )
$$;
revoke all on function public.has_joined_staff(uuid) from public, anon, service_role;
grant execute on function public.has_joined_staff(uuid) to authenticated;
