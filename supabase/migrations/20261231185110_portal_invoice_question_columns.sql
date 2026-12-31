-- Buyers read only their account's question dates, never staff responder ids
-- or future internal columns on the staff-shared base table (#2865).
-- Deploy the matching portal_invoice reader with this migration.
drop policy customer_read on public.invoice_questions;

-- security-definer: justified -- no customer SELECT on invoice_questions;
-- my_customer_ids() limits this projection to the caller's customer accounts.
-- Pass an invoice id for a detail read so the predicate runs before projection.
create function public.portal_invoice_question_rows(p_invoice uuid default null)
returns table (invoice_id uuid, customer_id uuid, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select q.invoice_id, q.customer_id, q.created_at
  from public.invoice_questions q
  where q.customer_id in (select public.my_customer_ids())
    and (p_invoice is null or q.invoice_id = p_invoice);
$$;
comment on function public.portal_invoice_question_rows(uuid) is
  'portal question dates only; never add staff ids, question bodies or internal reply columns';
revoke all on function public.portal_invoice_question_rows(uuid) from public, anon, authenticated, service_role;
grant execute on function public.portal_invoice_question_rows(uuid) to authenticated;

create view public.portal_invoice_questions with (security_invoker = true) as
  select * from public.portal_invoice_question_rows();
grant select on public.portal_invoice_questions to authenticated;
