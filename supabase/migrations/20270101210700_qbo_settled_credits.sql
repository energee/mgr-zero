-- A QuickBooks sync also stops reading a credit memo, and an invoice closed by credit alone, after
-- 90 days (#2718). Before, both were read by every sync for good, so a sync grew with the brewery's
-- whole history until it no longer fit in its three minutes.
--
-- What is given up, as for paid invoices since #758: MGR does not notice an edit or deletion made in
-- QuickBooks after those 90 days. For a credit memo that includes one whose credit is still unused.
create or replace function private.track_qbo_settled_at() returns trigger
language plpgsql set search_path = '' as $$
declare v_settled boolean := new.qbo_remote_state in ('voided','deleted')
  -- Nothing is left to collect on a credit memo, so it is settled once QuickBooks has it.
  or (new.kind = 'credit_memo' and new.qbo_invoice_id is not null)
  -- Paid, closed by credit, or sent with a $0.00 total. An unknown balance is not a zero one: that
  -- invoice stays open.
  or coalesce(new.qbo_balance_cents = 0, false);
begin
  new.qbo_settled_at := case when not v_settled then null
    -- Another QuickBooks document starts its own 90 days, as after a deleted one is sent again.
    when new.qbo_invoice_id is distinct from old.qbo_invoice_id then now()
    -- Keep the first time it settled.
    else coalesce(old.qbo_settled_at, now()) end;
  return new;
end $$;

-- Writing the column runs the trigger, so documents already in QuickBooks follow the new rule too.
-- One that had no settled date gets today, and is read for 90 more days.
update public.invoices set qbo_remote_state = qbo_remote_state where qbo_invoice_id is not null;
