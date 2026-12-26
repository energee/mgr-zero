-- The first day whose sales go to QuickBooks from MGR. Earlier sales were billed there by hand.
-- Kept on qbo_connections because a disconnect only changes that row's state and a reconnect updates
-- it in place, even for another company. Null means no limit.
alter table public.qbo_connections add column start_on date;

-- Only the insert is a first connection. The conflict branch leaves start_on alone, so a brewery that
-- connected before this column existed keeps its null.
do $migration$
declare
  definition text := pg_get_functiondef('public.complete_qbo_oauth(uuid,uuid,text,text,text,text,timestamptz,integer,integer,integer,text[])'::regprocedure);
  columns text := 'connected_by,updated_at,granted_scopes)';
  inserted text := 'p_actor,now(),v_scopes)';
begin
  if strpos(definition, columns) = 0 or strpos(definition, inserted) = 0 then
    raise exception 'complete_qbo_oauth insert changed';
  end if;
  definition := replace(definition, columns, 'connected_by,updated_at,granted_scopes,start_on)');
  execute replace(definition, inserted, 'p_actor,now(),v_scopes,private.brewery_today(i.brewery_id))');
end $migration$;

create function public.set_qbo_start_date(p_brewery uuid, p_start_on date, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  if p_start_on is null then raise exception 'QuickBooks start date required'; end if;
  v_replay:=private.claim_command_request(p_brewery,'set_qbo_start_date',p_request_id,
    jsonb_build_object('startOn',p_start_on));
  if v_replay is not null then return v_replay; end if;
  update public.qbo_connections set start_on=p_start_on,updated_at=now()
    where brewery_id=p_brewery and state='connected';
  if not found then raise exception 'QuickBooks connection required'; end if;
  return private.complete_command_request(p_request_id,jsonb_build_object('startOn',p_start_on));
end $$;
revoke all on function public.set_qbo_start_date(uuid,date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.set_qbo_start_date(uuid,date,uuid) to authenticated;

-- PostgREST computed field, like invoice_has_mgr_payment. True when the start date keeps this document
-- out of QuickBooks: it, or a sale this credit memo credits, was issued before that day.
-- A push that already started may be in QuickBooks, so its document stays unsent and retryable.
-- Security definer because Warehouse reads invoices but not qbo_connections or qbo_pushes.
create function public.invoice_before_qbo_start(public.invoices)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff($1.brewery_id, array['admin','sales','warehouse']::public.staff_role[]);
  return exists (
      select 1 from public.qbo_connections c
      where c.brewery_id = $1.brewery_id and (
        $1.issued_on < c.start_on
        or exists (
          select 1 from public.invoice_lines credit
          join public.invoice_lines original
            on original.id = credit.credited_invoice_line_id and original.brewery_id = credit.brewery_id
          join public.invoices sale on sale.id = original.invoice_id and sale.brewery_id = original.brewery_id
          where credit.invoice_id = $1.id and credit.brewery_id = $1.brewery_id and sale.issued_on < c.start_on)))
    and not exists (
      select 1 from public.qbo_pushes p
      where p.invoice_id = $1.id and p.brewery_id = $1.brewery_id and p.status = 'pending');
end $$;
revoke all on function public.invoice_before_qbo_start(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.invoice_before_qbo_start(public.invoices) to authenticated;

-- Refuse a new attempt only. A pending push and one already in QuickBooks have returned by this point.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  new_attempt text := '  -- QuickBooks never receives a sale with payments recorded in MGR. Its credit';
begin
  if strpos(definition, new_attempt) = 0 then
    raise exception 'start_qbo_push new-attempt checks changed';
  end if;
  execute replace(definition, new_attempt, $new$  if public.invoice_before_qbo_start(v_inv) then
    raise exception '%', case when v_inv.kind='credit_memo'
      then format('the credited sale was issued before the QuickBooks start date, %s, so enter this credit in QuickBooks by hand', to_char(v_conn.start_on,'FMMonth FMDD, YYYY'))
      else format('this invoice was issued before the QuickBooks start date, %s, so it is not sent to QuickBooks', to_char(v_conn.start_on,'FMMonth FMDD, YYYY')) end;
  end if;
$new$ || new_attempt);
end $migration$;
