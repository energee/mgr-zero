-- A credit memo may hold a free line, as an invoice may (#2806). The refusal is for a credit line that
-- would add money, but it also caught $0.00, so one free beer kept the whole credit, and the deposit
-- refund beside it, out of QuickBooks. Everything else in start_qbo_push stays as installed.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  credit_amount text := 'il.amount_cents>=0';
begin
  if (length(definition) - length(replace(definition, credit_amount, ''))) / length(credit_amount) <> 1 then
    raise exception 'start_qbo_push credit line check changed';
  end if;
  execute replace(definition, credit_amount, 'il.amount_cents>0');
end $migration$;
