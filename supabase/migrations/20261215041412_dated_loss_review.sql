-- Review each generic loss in the same period as the removal report, including
-- completions entered later with occurred_on. Reuse the reporting date owner;
-- reattribution still posts its signed correction in the recording period.
create or replace function public.get_loss_review(p_brewery uuid, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  perform private.assert_staff_read(p_brewery, array['admin','sales']::public.staff_role[]);
  if p_end < p_start then raise exception 'the period ends before it starts'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'adjustment_id', root.id,
    'batch_id', batch.id,
    'batch_no', batch.batch_no,
    'closed_at', batch.closed_at,
    'kind', case when batch.completion_adjustment_id = root.id then 'completion' else 'transfer' end,
    'original_bbl', (-root.bbl)::text,
    'remaining_bbl', (-root.bbl - coalesce(allocated.bbl, 0))::text,
    'allocations', coalesce(allocated.rows, '[]'::jsonb)
  ) order by posted.d, root.created_at, root.id), '[]'::jsonb) into v_result
  from private.report_cellar_removals(p_brewery, p_start, p_end) posted
  join public.volume_adjustments root on root.id = posted.id and root.brewery_id = p_brewery
  join public.vessel_occupancies occupancy on occupancy.id = root.occupancy_id and occupancy.brewery_id = root.brewery_id
  join public.batches batch on batch.id = occupancy.batch_id and batch.brewery_id = root.brewery_id
  left join lateral (
    select sum(r.bbl) bbl, jsonb_agg(jsonb_build_object(
      'id', r.id, 'bbl', r.bbl::text, 'classification', r.target_class,
      'destination_state', r.dest_state, 'tax_treatment', r.tax_treatment,
      'created_at', r.created_at, 'created_by', r.created_by
    ) order by r.created_at, r.id) rows
    from public.volume_adjustment_reclassifications r
    where r.brewery_id = root.brewery_id and r.source_adjustment_id = root.id
  ) allocated on true
  where root.bbl < 0 and root.reason = 'loss' and root.removal_class = 'loss' and root.reclassification_id is null;
  return v_result;
end $$;
