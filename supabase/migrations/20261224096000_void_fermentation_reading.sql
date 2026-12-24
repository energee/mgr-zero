-- Void a mistyped or misplaced fermentation reading, and optionally put the right
-- values in its place.
-- A void MOVES the row out of fermentation_readings into fermentation_reading_voids,
-- with its reason. Everything that reads fermentation_readings (OG and FG, current
-- gravity, the overdue rule, the backdating guards, release weights) then skips it
-- without a filter that one of them could miss. Only the reading log reads the voids.
-- Like invoice_payment_voids, a void is its own row and is never changed.

create table public.fermentation_reading_voids (
  -- The voided reading: its own id and columns, as fermentation_readings held them.
  id uuid primary key,
  brewery_id uuid not null references public.breweries(id),
  batch_id uuid not null,
  occupancy_id uuid,
  at timestamptz not null,
  temp_f numeric(5,1), ph numeric(4,2), gravity_plato numeric(5,2),
  note text,
  created_by uuid not null references auth.users(id),
  reason text not null check (btrim(reason) <> '' and length(reason) <= 500),
  voided_by uuid not null references auth.users(id),
  voided_at timestamptz not null default now(),
  foreign key (batch_id, brewery_id) references public.batches (id, brewery_id),
  foreign key (occupancy_id, batch_id, brewery_id) references public.vessel_occupancies (id, batch_id, brewery_id)
);
create index fermentation_reading_voids_brewery_batch on public.fermentation_reading_voids (brewery_id, batch_id);

alter table public.fermentation_reading_voids enable row level security;
revoke all on public.fermentation_reading_voids from public, anon, authenticated, service_role;
grant select on public.fermentation_reading_voids to authenticated;
-- The same readers as fermentation_readings.
create policy staff_read on public.fermentation_reading_voids for select to authenticated using (
  (brewery_id in (select public.my_staff_brewery_ids(array['admin','sales','warehouse','brewer']::public.staff_role[])))
);

-- A replacement keeps the voided reading's time, tank and batch. That is what lets a
-- completed batch be corrected: record_fermentation_reading takes no new reading there.
-- With no temperature, gravity or pH given, the reading is only voided.
create function public.void_fermentation_reading(
  p_brewery uuid, p_reading uuid, p_reason text, p_temp_f numeric, p_gravity_plato numeric, p_ph numeric, p_note text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_replay jsonb; v_row public.fermentation_readings; v_replacement uuid;
begin
  v_actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  if nullif(btrim(p_reason), '') is null or length(btrim(p_reason)) > 500 then
    raise exception 'void reason must be 1 to 500 characters'; end if;
  v_replay := private.claim_command_request(p_brewery, 'void_fermentation_reading', p_request_id,
    jsonb_build_object('reading', p_reading, 'reason', btrim(p_reason), 'temp_f', p_temp_f,
      'gravity_plato', p_gravity_plato, 'ph', p_ph, 'note', p_note));
  if v_replay is not null then return v_replay; end if;

  perform private.lock_cellar_workflow(p_brewery);
  if exists (select 1 from public.fermentation_reading_voids where id = p_reading and brewery_id = p_brewery)
    then raise exception 'this reading is already voided'; end if;
  delete from public.fermentation_readings where id = p_reading and brewery_id = p_brewery returning * into v_row;
  if not found then raise exception 'reading not found'; end if;
  insert into public.fermentation_reading_voids
    (id, brewery_id, batch_id, occupancy_id, at, temp_f, ph, gravity_plato, note, created_by, reason, voided_by)
  values (v_row.id, v_row.brewery_id, v_row.batch_id, v_row.occupancy_id, v_row.at, v_row.temp_f, v_row.ph,
    v_row.gravity_plato, v_row.note, v_row.created_by, btrim(p_reason), v_actor);

  -- An overdue reminder's key names the newest reading, and a key is only ever sent once.
  -- With this reading gone, the key it had resolved can come back. Rename the tank's
  -- resolved keys, so the next chat scan sends that reminder again. A scan resolving the
  -- key at this very moment can be missed; Today still shows the tank as overdue.
  with retired as (
    update public.notification_occurrences set semantic_key = semantic_key || ':void:' || p_request_id
      where brewery_id = p_brewery and reason = 'fermentation_reading_overdue' and state = 'resolved'
        and subject_id = v_row.occupancy_id::text
        and semantic_key = reason || ':' || subject_id || ':' || source_version
      returning id)
  update public.notification_deliveries d set semantic_key = d.semantic_key || ':void:' || p_request_id
    from retired where d.occurrence_id = retired.id;

  if num_nonnulls(p_temp_f, p_gravity_plato, p_ph) > 0 then
    insert into public.fermentation_readings (brewery_id, batch_id, occupancy_id, at, temp_f, gravity_plato, ph, note, created_by)
    values (p_brewery, v_row.batch_id, v_row.occupancy_id, v_row.at, p_temp_f, p_gravity_plato, p_ph, p_note, v_actor)
    returning id into v_replacement;
  end if;
  return private.complete_command_request(p_request_id, jsonb_build_object('readingId', p_reading, 'replacementId', v_replacement));
end $$;
revoke all on function public.void_fermentation_reading(uuid, uuid, text, numeric, numeric, numeric, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.void_fermentation_reading(uuid, uuid, text, numeric, numeric, numeric, text, uuid) to authenticated;
