-- Keep a contract's drawdowns attached to the vendor and material ordered.
-- Contract updates already lock their row. PO links take a conflicting SHARE
-- lock before checking identity, so either side observes the other's commit.
create function private.guard_contract_identity()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.vendor_id, new.material_id) is distinct from (old.vendor_id, old.material_id)
     and exists (select 1 from public.purchase_order_lines where contract_id = old.id) then
    raise exception using errcode = 'MG409',
      message = 'Contract is on purchase orders. Keep its vendor and material; set an end date and create a new contract instead.';
  end if;
  return new;
end $$;

create trigger material_contracts_identity
before update of vendor_id, material_id on public.material_contracts
for each row execute function private.guard_contract_identity();

create function private.guard_purchase_order_contract()
returns trigger language plpgsql set search_path = '' as $$
declare v_contract public.material_contracts; v_vendor uuid;
begin
  if new.contract_id is null then return new; end if;
  select * into v_contract from public.material_contracts
    where id = new.contract_id and brewery_id = new.brewery_id for share;
  select vendor_id into v_vendor from public.purchase_orders
    where id = new.po_id and brewery_id = new.brewery_id;
  if v_contract.id is null or v_contract.vendor_id is distinct from v_vendor
     or v_contract.material_id is distinct from new.material_id then
    raise exception using errcode = 'MG409',
      message = 'Contract no longer matches this purchase order vendor and material. Choose a matching contract and try again.';
  end if;
  return new;
end $$;

create trigger purchase_order_lines_contract_identity
before insert or update of contract_id, material_id, po_id, brewery_id on public.purchase_order_lines
for each row execute function private.guard_purchase_order_contract();

revoke all on function private.guard_contract_identity(), private.guard_purchase_order_contract()
  from public, anon, authenticated, service_role;
