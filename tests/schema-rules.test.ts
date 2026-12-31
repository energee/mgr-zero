// tests/schema-rules.test.ts — schema-wide rules read straight from pg_catalog,
// so .agents/ARCHITECTURE.md conventions are gates, not prose (psql via
// tests/helpers.ts). Lifted from MGR v1's check-* scripts, each of which
// was written after a Supabase advisor finding or a real bug.
import { describe, it, expect } from "vitest";
import { sql } from "./helpers";

describe("schema rules", () => {
  it("every public table has RLS enabled", () => {
    expect(sql(`select tablename from pg_tables where schemaname='public' and not rowsecurity order by 1`)).toEqual([]);
  });

  it("every permissive (true) policy carries an RLS-EXCEPTION comment", () => {
    // v1 00198: a policy that allows everything must say why, or CI fails.
    expect(sql(`
      select p.polname || ' on ' || c.relname
      from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.relnamespace = 'public'::regnamespace
        and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')
        and coalesce(obj_description(p.oid, 'pg_policy'), '') not like 'RLS-EXCEPTION:%'
      order by 1`)).toEqual([]);
  });

  it("every public view is security_invoker", () => {
    expect(sql(`
      select c.relname from pg_class c
      where c.relkind = 'v' and c.relnamespace = 'public'::regnamespace
        and not coalesce(array_to_string(c.reloptions, ',') like '%security_invoker=true%', false)
      order by 1`)).toEqual([]);
  });

  it("every public function pins search_path", () => {
    expect(sql(`
      select p.proname from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') -- skip extension-owned
        and not coalesce(array_to_string(p.proconfig, ',') like '%search_path=%', false)
      order by 1`)).toEqual([]);
  });

  it("security definer functions are not callable by anon", () => {
    // Definer functions bypass RLS; anon must never reach one.
    expect(sql(`
      select p.proname from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and has_function_privilege('anon', p.oid, 'execute')
      order by 1`)).toEqual([]);
  });

  it("application roles cannot execute private functions", () => {
    expect(sql(`
      select p.proname
      from pg_proc p
      where p.pronamespace = 'private'::regnamespace
        and (
          has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('authenticated', p.oid, 'execute')
        )
      order by 1`)).toEqual([]);
  });

  it("future public and private objects default to no application-role privileges", () => {
    expect(sql(`
      begin;
      create table public.task3_default_acl_table (id int);
      create sequence public.task3_default_acl_sequence;
      create function public.task3_default_acl_function() returns int
        language sql set search_path = '' as $$ select 1 $$;
      create function private.task3_default_acl_function() returns int
        language sql set search_path = '' as $$ select 1 $$;
      select object_name
      from (
        values
          ('public table', has_table_privilege('anon', 'public.task3_default_acl_table', 'select')
            or has_table_privilege('authenticated', 'public.task3_default_acl_table', 'select')),
          ('public sequence', has_sequence_privilege('anon', 'public.task3_default_acl_sequence', 'usage')
            or has_sequence_privilege('authenticated', 'public.task3_default_acl_sequence', 'usage')),
          ('public function', has_function_privilege('anon', 'public.task3_default_acl_function()', 'execute')
            or has_function_privilege('authenticated', 'public.task3_default_acl_function()', 'execute')),
          ('private function', has_function_privilege('anon', 'private.task3_default_acl_function()', 'execute')
            or has_function_privilege('authenticated', 'private.task3_default_acl_function()', 'execute'))
      ) exposed(object_name, allowed)
      where allowed;
      rollback;
    `, true)).toEqual([]);
  });

  it("service_role retains the explicit membership writes used by invitations", () => {
    expect(sql(`
      select relname
      from (values ('brewery_users'), ('customer_users')) as required(relname)
      where not has_table_privilege('service_role', 'public.' || relname, 'insert')
      order by 1`)).toEqual([]);
  });

  it("pins customer brewery exposure to portal_brewery columns, not the base table", () => {
    // Table-level SELECT on breweries is shared by staff and customers
    // (both are `authenticated`); the customer path is a view projection
    // plus no customer SELECT policy on the base table.
    // customer_phone joins the projection deliberately: it is the number the
    // portal prints when online payment is unavailable (Program 10).
    expect(sql(`
      select attname from pg_attribute
      where attrelid = 'public.portal_brewery'::regclass
        and attnum > 0 and not attisdropped
      order by attnum
    `)).toEqual(["id", "name", "timezone", "customer_phone", "portal_fulfillment_location_id"]);
    expect(sql(`
      select pg_get_function_result('public.portal_brewery_rows()'::regprocedure)
    `)).toEqual(["TABLE(id uuid, name text, timezone text, customer_phone text, portal_fulfillment_location_id uuid)"]);
    expect(sql(`
      select polname from pg_policy
      where polrelid = 'public.breweries'::regclass
      order by 1
    `)).toEqual(["staff_read"]); // updates only via the definer set_portal_fulfillment_source RPC
    expect(sql(`
      select col_description('public.breweries'::regclass, attnum)
      from pg_attribute
      where attrelid = 'public.breweries'::regclass and attname = 'settings'
    `)).toEqual(["staff-only; never store secrets here"]);
    expect(sql(`
      select coalesce(array_to_string(c.reloptions, ','), '')
      from pg_class c
      where c.oid = 'public.portal_brewery'::regclass
    `)).toEqual(["security_invoker=true"]);
  });

  // A view's columns in order, comma-joined; pins what a portal projection exposes.
  const columns = (view: string) => sql(`
    select string_agg(attname, ',' order by attnum) from pg_attribute
    where attrelid = 'public.${view}'::regclass and attnum > 0 and not attisdropped`)[0];

  it("pins customer identity to safe owned columns and removes unused catalog policies (#793)", () => {
    expect(sql(`
      select c.relname || ':' || p.polname from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.oid in ('public.customers'::regclass, 'public.brands'::regclass, 'public.formats'::regclass, 'public.channel_prices'::regclass)
      and p.polcmd = 'r' order by 1
    `)).toEqual(["brands:staff_read", "channel_prices:staff_read", "customers:staff_read", "formats:staff_read"]);
    expect(columns("portal_customers")).toBe("id,brewery_id,name,sale_channel_id");
    expect(sql(`select pg_get_function_result('public.portal_customer_rows()'::regprocedure)`))
      .toEqual(["TABLE(id uuid, brewery_id uuid, name text, sale_channel_id uuid)"]);
  });

  it("pins invoice question reads to staff and exposes only owned question dates to buyers (#2865)", () => {
    expect(sql(`
      select polname from pg_policy where polrelid = 'public.invoice_questions'::regclass
      and polcmd = 'r' order by 1
    `)).toEqual(["staff_read"]);
    expect(columns("portal_invoice_questions")).toBe("invoice_id,customer_id,created_at");
    expect(sql(`select pg_get_function_result('public.portal_invoice_question_rows(uuid)'::regprocedure)`))
      .toEqual(["TABLE(invoice_id uuid, customer_id uuid, created_at timestamp with time zone)"]);
  });

  it("pins buyer reads of invoices, invoice lines, order events, shipments and deliveries to portal projections (#754)", () => {
    // Same reason as portal_brewery: a customer policy on the base table would
    // expose every column, since staff and customers share the table grant.
    expect(sql(`
      select c.relname || ':' || p.polname from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.oid in ('public.invoices'::regclass, 'public.invoice_lines'::regclass, 'public.order_events'::regclass,
                      'public.shipments'::regclass, 'public.deliveries'::regclass)
      order by 1
    `)).toEqual(["deliveries:staff_read", "invoice_lines:staff_read", "invoices:staff_read", "order_events:staff_read", "shipments:staff_read"]);
    expect(columns("portal_invoices")).toBe("id,brewery_id,customer_id,shipment_id,invoice_no,kind,issued_on,due_on,paid_at,qbo_remote_state,qbo_total_cents,qbo_tax_cents,qbo_balance_cents,qbo_accountant_drift,written_off_at,created_at,invoice_lines,settled_without_payment,no_payment_due");
    expect(columns("portal_order_events")).toBe("id,order_id,event,created_at");
    expect(columns("portal_shipments")).toBe("id,order_id,invoice_timing,shipped_at");
    expect(columns("portal_keg_deposits")).toBe("customer_id,keg_size,kegs_on_deposit,deposit_cents");
  });

  it("pins buyer reads of orders, order lines and skus to portal projections (#788)", () => {
    // Same reason as #754: buyers never read orders.created_by or order_lines.qty_picked.
    expect(sql(`
      select c.relname || ':' || p.polname from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.oid in ('public.orders'::regclass, 'public.order_lines'::regclass,
                      'public.order_deposit_lines'::regclass, 'public.skus'::regclass)
      order by 1
    `)).toEqual(["order_deposit_lines:staff_read", "order_lines:staff_read", "orders:staff_read", "skus:staff_read"]);
    expect(columns("portal_orders")).toBe("id,brewery_id,customer_id,order_no,status,ship_to_id,requested_ship_date,po_number,note,created_at,ship_tos,order_lines,shipped_at");
    expect(columns("portal_sku_prices")).toBe("brewery_id,sale_channel_id,sku_id,sku_name,brand_name,unit_price_cents,package_type,keg_size,units_per_case,pallet_fit,brand_alias,format_name,pallet_fit_mixed,bbl_per_unit,packaging_lb,height_in");
  });

  it("restricts brewery_counters keys to committed document kinds", () => {
    expect(sql(`
      select pg_get_constraintdef(oid) from pg_constraint
      where conrelid = 'public.brewery_counters'::regclass and contype = 'c'
    `)).toEqual(["CHECK ((key = ANY (ARRAY['batch'::text, 'run'::text, 'po'::text, 'order'::text, 'invoice'::text, 'transfer'::text])))"]);
  });

  it("keeps integration token storage private and token columns out of public metadata", () => {
    expect(sql(`
      select 'column:' || c.relname || ':' || a.attname
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      where c.relnamespace = 'public'::regnamespace
        and c.relname in ('qbo_connections', 'pos_connections')
        and a.attnum > 0 and not a.attisdropped
        and a.attname in ('access_token', 'refresh_token')
      union all
      select 'schema:' || role || ':' || privilege
      from (values
        ('anon'::name, 'usage'::text), ('anon'::name, 'create'),
        ('authenticated'::name, 'usage'), ('authenticated'::name, 'create'),
        ('service_role'::name, 'create')
      ) checks(role, privilege)
      -- service_role holds USAGE for the UUID default and pure channel-name index expression.
      where has_schema_privilege(role, 'private', privilege)
      union all
      select 'table:' || role || ':' || privilege
      from (values
        ('anon'::name), ('authenticated'::name), ('service_role'::name)
      ) roles(role)
      cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate'), ('references'), ('trigger')) privileges(privilege)
      where has_table_privilege(role, 'private.integration_tokens', privilege)
      union all
      select 'private:integration_tokens:rls'
      where not (select relrowsecurity from pg_class where oid = 'private.integration_tokens'::regclass)
      order by 1
    `)).toEqual([]);
  });

  it("pins service-only integration token RPC execute privileges by signature", () => {
    expect(sql(`
      with token_functions as (
        select p.oid, p.oid::regprocedure::text as signature
        from pg_proc p
        where p.oid::regprocedure::text in (
          'store_integration_tokens(uuid,text,uuid,uuid,text,text)',
          'read_integration_tokens(uuid,text,uuid,uuid)'
        )
      ),
      actual as (
        select role, signature
        from token_functions
        cross join (values ('anon'::name), ('authenticated'::name), ('service_role'::name)) roles(role)
        where has_function_privilege(role, oid, 'execute')
      ),
      expected(role, signature) as (
        values
          ('service_role'::name, 'store_integration_tokens(uuid,text,uuid,uuid,text,text)'::text),
          ('service_role'::name, 'read_integration_tokens(uuid,text,uuid,uuid)'::text)
      )
      select 'extra:' || role || ':' || signature
      from (select * from actual except select * from expected) extra
      union all
      select 'missing:' || role || ':' || signature
      from (select * from expected except select * from actual) missing
      order by 1
    `)).toEqual([]);
  });

  // `supabase_admin` is a reserved bootstrap role; its exposure is controlled
  // by config, while migrations can safely audit only their own future defaults.
  it("revokes Data API roles from future public objects created by the migration role", () => {
    expect(sql(`
      with creators as (
        select oid, rolname from pg_roles where oid = current_user::regrole
      ),
      object_types(defaclobjtype) as (
        values ('r'::"char"), ('S'::"char"), ('f'::"char")
      ),
      schema_defaults as (
        select creators.oid, creators.rolname, object_types.defaclobjtype, d.defaclacl
        from creators
        cross join object_types
        left join pg_default_acl d on d.defaclrole = creators.oid
          and d.defaclnamespace = 'public'::regnamespace
          and d.defaclobjtype = object_types.defaclobjtype
      ),
      forbidden as (
        select 'schema:' || schema_defaults.rolname || ':' || defaclobjtype::text || ':' ||
          coalesce(grantee.rolname, 'PUBLIC') || ':' || permissions.privilege_type
        from schema_defaults
        cross join lateral aclexplode(coalesce(defaclacl, acldefault(defaclobjtype, oid))) permissions
        left join pg_roles grantee on grantee.oid = permissions.grantee
        where permissions.grantee = 0 or grantee.rolname in ('anon', 'authenticated', 'service_role')
        union all
        select 'global:' || owner.rolname || ':' || d.defaclobjtype::text || ':' ||
          coalesce(grantee.rolname, 'PUBLIC') || ':' || permissions.privilege_type
        from pg_default_acl d
        join creators owner on owner.oid = d.defaclrole
        cross join lateral aclexplode(d.defaclacl) permissions
        left join pg_roles grantee on grantee.oid = permissions.grantee
        where d.defaclnamespace = 0
          and (permissions.grantee = 0 or grantee.rolname in ('anon', 'authenticated', 'service_role'))
      )
      select * from forbidden order by 1
    `)).toEqual([]);
  });
});
