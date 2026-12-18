import { afterEach, expect, it } from "vitest";
import { importColumns, syncColumnsSql } from "../scripts/sync-db.mjs";
import { closePgSessions, pgSession } from "./helpers";

afterEach(closePgSessions);

it("plans a business refresh without migration history, preserving local identities, accounts and credentials", async () => {
  const db = await pgSession();
  const { rows } = await db.query(syncColumnsSql);
  const records = new Map(rows.map(row => [row.name, row]));
  const columns = await importColumns(db, records);
  expect(columns.get("orders")).toContainEqual(expect.objectContaining({ col: "created_by", actor: true }));
  expect(columns.get("receipt_lines")).toContainEqual(expect.objectContaining({ col: "seq", identity: true }));
  expect(columns.get("invoices")).not.toContainEqual(expect.objectContaining({ col: "qbo_sync_token" }));
  expect(columns.get("invoices")).not.toContainEqual(expect.objectContaining({ col: "qbo_idempotency_key" }));
  expect(columns.has("brewery_users")).toBe(false);
  expect(columns.has("customer_users")).toBe(false);
});

it.each([
  ["extra production field", `columns::jsonb || '[{"col":"new_field","type":"text","identity":false,"actor":false}]'::jsonb`],
  ["missing production field", "columns::jsonb - 0"],
  ["changed type", `jsonb_set(columns::jsonb, '{0,type}', '"bigint"')`],
  ["changed Auth reference", `jsonb_set(columns::jsonb, '{0,actor}', to_jsonb(not (columns::jsonb->0->>'actor')::boolean))`],
])("rejects an empty table with a %s before importing", async (_, change) => {
  const db = await pgSession();
  const { rows } = await db.query(`select name, null as data, 0 as n,
    case when name = 'vendors' then (${change})::text else columns end as columns
    from (${syncColumnsSql}) source`);
  const records = new Map(rows.map(row => [row.name, row]));
  await expect(importColumns(db, records)).rejects.toThrow("Incompatible sync columns: public.vendors");
});
