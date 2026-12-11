-- A batch's brand after scheduling (schedule_batch was the only writer), so a
-- batch scheduled or imported without one can still get one. Refused once the
-- brand is in use: a cancelled or completed batch, a packaging run drawing on
-- it (private.batch_packaged), or a release, whose SKUs must be the batch's brand.
create function public.set_batch_brand(p_brewery uuid, p_batch uuid, p_brand uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_row public.batches;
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
  if v_row.closed_at is not null or private.batch_packaged(p_brewery, p_batch)
    then raise exception 'this batch is already packaged or completed; its brand cannot change'; end if;
  if exists (select 1 from public.releases where brewery_id = p_brewery and batch_id = p_batch and withdrawn_at is null)
    then raise exception 'this batch has a release; withdraw it before changing the brand'; end if;
  update public.batches set intended_brand_id = p_brand where brewery_id = p_brewery and id = p_batch returning * into v_row;
  return private.complete_command_request(p_request_id, to_jsonb(v_row));
end $$;
revoke all on function public.set_batch_brand(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_batch_brand(uuid, uuid, uuid, uuid) to authenticated;
