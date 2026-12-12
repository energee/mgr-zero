-- A batch packaged or completed without a brand (an import, say) can still be
-- given one: the brand its packaging runs packaged, so the batch names the beer
-- its lots already are. Every run that is not cancelled (the runs
-- private.batch_packaged counts) must be that one brand; a run's outputs are
-- always SKUs of the run's brand. Changing a brand the batch already has stays
-- refused once it is packaged or completed, as does a completed batch never packaged.
-- The release check is unchanged: a batch release needs SKUs of the batch's
-- brand, so a batch with no brand never has one.
create or replace function public.set_batch_brand(p_brewery uuid, p_batch uuid, p_brand uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.batches; v_packaged uuid[];
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_batch_brand', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'batch', p_batch, 'brand', p_brand));
  if v_replay is not null then return v_replay; end if;
  if not exists (select 1 from public.brands where id = p_brand and brewery_id = p_brewery)
    then raise exception 'brand not found'; end if;
  select * into v_row from public.batches where brewery_id = p_brewery and id = p_batch for update;
  if not found then raise exception 'batch not found'; end if;
  if v_row.cancelled_at is not null then raise exception 'this batch is cancelled; its brand cannot change'; end if;
  if v_row.closed_at is not null or private.batch_packaged(p_brewery, p_batch) then
    select array_agg(distinct r.brand_id) into v_packaged from public.packaging_runs r
    left join public.vessel_occupancies o on o.id = r.occupancy_id and o.brewery_id = r.brewery_id
    where r.brewery_id = p_brewery and r.cancelled_at is null
      and (r.batch_id = p_batch or o.batch_id = p_batch);
    if v_row.intended_brand_id is not null or v_packaged is null
      then raise exception 'this batch is already packaged or completed; its brand cannot change'; end if;
    if cardinality(v_packaged) > 1
      then raise exception 'this batch was packaged as more than one brand; its brand cannot be set'; end if;
    if v_packaged[1] <> p_brand then
      raise exception 'this batch was packaged as another brand (%); only that brand can be set',
        (select name from public.brands where id = v_packaged[1]);
    end if;
  end if;
  if exists (select 1 from public.releases where brewery_id = p_brewery and batch_id = p_batch and withdrawn_at is null)
    then raise exception 'this batch has a release; withdraw it before changing the brand'; end if;
  update public.batches set intended_brand_id = p_brand where brewery_id = p_brewery and id = p_batch returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_batch_brand(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_batch_brand(uuid, uuid, uuid, uuid) to authenticated;
