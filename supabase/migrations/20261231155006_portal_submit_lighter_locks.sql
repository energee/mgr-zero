-- #2798: placing a portal order took the strongest lock on the brewery and on every
-- record behind the quote. Any insert that names one of those records stopped until the
-- order was placed, and a writer that already held one of them, such as a keg being
-- tapped or staff saving the same draft, could deadlock with it. The lock order is
-- stated in .agents/ARCHITECTURE.md, Schema conventions.
do $migration$
declare
  v_target regprocedure := 'public.portal_submit_quote(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  -- Everything from the first quote lock up to the check that runs under them.
  v_start integer := strpos(v_definition, '  -- Lock every mutable row that contributed to the quote.');
  v_end integer := strpos(v_definition, '  v_current:=private.portal_quote_snapshot(');
  v_locks text;
  v_draft_lock text := $old$  -- A draft being submitted is locked first, as submit_order locks the order
  -- before its releases, so the two never wait on each other in a cycle.
  if p_order is not null then
    perform 1 from public.orders where id=p_order and brewery_id=p_brewery and customer_id=p_customer for update;
  end if;
$old$;
begin
  if v_start = 0 or v_end < v_start then
    raise exception 'portal_submit_quote quote locks did not match the expected definition';
  end if;
  v_locks := substr(v_definition, v_start, v_end - v_start);
  if strpos(v_locks, v_draft_lock) = 0
    or strpos(v_locks, 'perform 1 from public.breweries where id=p_brewery for update;') = 0 then
    raise exception 'portal_submit_quote draft or brewery lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_locks,
    $new$  -- The draft first, as every other order command does (#2798). Saving or cancelling
  -- it then waits here, before this holds a record that they need.
  if p_order is not null then
    perform 1 from public.orders where id=p_order and brewery_id=p_brewery and customer_id=p_customer for update;
  end if;
  -- "No key update" stops the same edits, deletes and other buyers as "update" does.
  -- It lets through the key-share lock that an insert takes on each record it names.
$new$ || replace(replace(v_locks, v_draft_lock, ''), 'for update', 'for no key update'));
end $migration$;

-- The brewery lock used to stop a first QuickBooks connection too, because its insert
-- names the brewery. Take the lock here, so it still waits for an order being placed.
do $migration$
declare
  v_target regprocedure := 'public.complete_qbo_oauth(uuid,uuid,text,text,text,text,timestamptz,integer,integer,integer,text[])'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := ' insert into public.qbo_connections(';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'complete_qbo_oauth insert did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, $new$ -- The quote that a buyer is placing depends on the connection (#2798).
 perform 1 from public.breweries where id=i.brewery_id for no key update;
$new$ || v_old);
end $migration$;

-- Raising an order line waited for an order being placed the same way (#1075).
-- A share lock still waits; the key-share lock no longer does.
do $migration$
declare
  v_target regprocedure := 'private.adjust_order_lines_impl(uuid,jsonb,text,text)'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_old text := $old$    -- #1075: key-share the brewery row before freezing the skus rows. The
    -- inserts below key-share it anyway; taking it first means this raise
    -- never holds a skus row while it waits for the brewery, which
    -- portal_submit_quote locks before the same skus rows.
    perform 1 from public.breweries where id=o.brewery_id for key share;$old$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'adjust_order_lines_impl brewery lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, $new$    -- #1075: wait here for an order being placed, before freezing the skus rows
    -- that portal_submit_quote locks after the brewery.
    perform 1 from public.breweries where id=o.brewery_id for share;$new$);
end $migration$;
