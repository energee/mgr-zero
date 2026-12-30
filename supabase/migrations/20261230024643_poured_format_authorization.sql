-- A pour's name and serving size are pricing work, not just its group assignment.
-- Check both row versions so changing an existing pour to packaged cannot bypass it.
create function private.guard_poured_format_write()
returns trigger language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and (
    (tg_op <> 'DELETE' and new.basis = 'poured')
    or (tg_op <> 'INSERT' and old.basis = 'poured')
  ) then
    perform private.assert_staff(coalesce(new.brewery_id, old.brewery_id), array['admin','sales']::public.staff_role[]);
    perform private.assert_staff(coalesce(new.brewery_id, old.brewery_id), array['admin','pricing_manager']::public.staff_role[]);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_poured_format_write() from public, anon, authenticated, service_role;

-- Only pours can have a price group (formats_poured_group_chk). This replaces
-- the assignment-only check on formats; brands keep their own trigger.
drop trigger formats_price_assignment on public.formats;
create trigger formats_poured_write before insert or update or delete on public.formats
for each row execute function private.guard_poured_format_write();
