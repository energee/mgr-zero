-- A retry may straddle a change in CSV validation. Only rows with a durable
-- outcome may skip current validation; import_csv_row still checks their payload.
create or replace function public.begin_csv_import(p_brewery uuid, p_kind text, p_rows jsonb, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_input jsonb := jsonb_build_object('kind', p_kind, 'rows', p_rows);
  v_finished integer[] := '{}';
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  if p_kind is null or p_kind not in ('customers','ship_tos','products_skus','channel_prices','opening_balances') then raise exception 'invalid import kind'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'rows must be an array'; end if;
  if jsonb_array_length(p_rows) not between 1 and 5000 then raise exception 'import requires 1–5000 rows'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where jsonb_typeof(r) <> 'object') then raise exception 'rows must be objects'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r, jsonb_each(r) f where jsonb_typeof(f.value) <> 'string') then raise exception 'CSV fields must be strings'; end if;
  if private.claim_command_request(p_brewery, 'import_csv', p_request_id, v_input) is null then
    perform private.complete_command_request(p_request_id, v_input);
  else
    v_finished := array(
      select n from generate_series(0, jsonb_array_length(p_rows) - 1) n
      join private.command_requests r on r.request_id = private.import_request_id(p_request_id, n::text)
      where r.actor_id = (select auth.uid()) and r.brewery_id = p_brewery
        and r.command_name = 'import_csv_row' and r.result is not null
    );
  end if;
  return jsonb_build_object('rows', jsonb_array_length(p_rows), 'finished', v_finished);
end $$;
