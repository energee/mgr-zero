import { afterEach, describe, expect, it } from "vitest";
import { admin, closePgSessions, makeBrewery, makeStaffCtx, pgSession, seedLocation, staffSession } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Fixture = {
  ctx: Ctx;
  vendor: { id: string };
  otherVendor: { id: string };
  material: { id: string };
  otherMaterial: { id: string };
  contract: { id: string };
  input: { vendorId: string; materialId: string; qtyCommitted: number; unitCostCents: number };
};

async function fixture(): Promise<Fixture> {
  const ctx = await makeStaffCtx((await makeBrewery()).id, "warehouse");
  const vendor = await runCommand("upsert_vendor", { name: "Contract supplier" }, ctx) as { id: string };
  const otherVendor = await runCommand("upsert_vendor", { name: "Other supplier" }, ctx) as { id: string };
  const material = await runCommand("upsert_material", { name: "Contract malt", category: "malt", baseUom: "lb", purchaseUom: "lb", lotTracked: false }, ctx) as { id: string };
  const otherMaterial = await runCommand("upsert_material", { name: "Other malt", category: "malt", baseUom: "lb", purchaseUom: "lb" }, ctx) as { id: string };
  const input = { vendorId: vendor.id, materialId: material.id, qtyCommitted: 100, unitCostCents: 500 };
  const contract = await runCommand("upsert_material_contract", input, ctx) as { id: string };
  return { ctx, vendor, otherVendor, material, otherMaterial, contract, input };
}

async function createOrder(f: Fixture, linked = true) {
  return await runCommand("create_purchase_order", {
    vendorId: f.vendor.id,
    lines: [{ materialId: f.material.id, qtyOrdered: 10, contractId: linked ? f.contract.id : undefined }],
  }, f.ctx) as { id: string };
}

async function balance(f: Fixture) {
  const result = await f.ctx.db.from("contract_balances").select("vendor_id, material_id, qty_received, qty_on_order, qty_available").eq("contract_id", f.contract.id).single();
  if (result.error) throw result.error;
  return result.data;
}

describe("contract identity", () => {
  afterEach(closePgSessions);

  it("allows identity edits before use and keeps purchasing permissions at the RPC", async () => {
    const f = await fixture();
    const input = { ...f.input, id: f.contract.id, vendorId: f.otherVendor.id, materialId: f.otherMaterial.id };
    expect(await runCommand("upsert_material_contract", input, f.ctx)).toMatchObject({ vendor_id: f.otherVendor.id, material_id: f.otherMaterial.id });
    const brewer = await makeStaffCtx(f.ctx.breweryId, "brewer");
    expect(await runCommand("upsert_material_contract", { ...input, qtyCommitted: 150 }, brewer)).toMatchObject({ qty_committed: 150 });
    for (const ctx of [await makeStaffCtx(f.ctx.breweryId, "sales"), await makeStaffCtx((await makeBrewery()).id, "warehouse")]) {
      const result = await ctx.db.rpc("upsert_material_contract", {
        p_brewery: f.ctx.breweryId, p_contract: f.contract.id, p_vendor: f.otherVendor.id, p_material: f.otherMaterial.id,
        p_qty_committed: 999, p_unit_cost_cents: null, p_starts_on: null, p_ends_on: null, p_contract_no: null, p_request_id: crypto.randomUUID(),
      });
      expect(result.error?.code).toBe("42501");
    }
  });

  it.each(["draft", "cancelled", "sent", "received"] as const)("keeps identity and balances for a %s order while allowing other edits", async status => {
    const f = await fixture();
    const po = await createOrder(f);
    if (status === "cancelled") await runCommand("cancel_purchase_order", { poId: po.id, reason: "No longer needed" }, f.ctx);
    if (status === "sent" || status === "received") await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, f.ctx);
    if (status === "received") {
      const location = await seedLocation(f.ctx.breweryId);
      const detail = await runCommand("get_purchase_order", { poId: po.id }, f.ctx) as { lines: { id: string }[] };
      await runCommand("receive_purchase_order", {
        poId: po.id, locationId: location.id, binId: location.binId,
        lines: [{ poLineId: detail.lines[0].id, qtyCounted: 10 }],
      }, f.ctx);
    }
    const before = await balance(f);
    for (const change of [{ vendorId: f.otherVendor.id }, { materialId: f.otherMaterial.id }]) {
      await expect(runCommand("upsert_material_contract", { ...f.input, id: f.contract.id, ...change }, f.ctx))
        .rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringContaining("Keep its vendor and material") });
      expect(await balance(f)).toEqual(before);
    }
    // A rejected save leaves no request claim: correcting the identity can use the same request ID.
    const requestId = crypto.randomUUID();
    const rpc = (vendor: string) => f.ctx.db.rpc("upsert_material_contract", {
      p_brewery: f.ctx.breweryId, p_contract: f.contract.id, p_vendor: vendor, p_material: f.material.id,
      p_qty_committed: 120, p_unit_cost_cents: 550, p_starts_on: "2026-01-01", p_ends_on: "2026-12-31", p_contract_no: "Revised", p_request_id: requestId,
    });
    expect((await rpc(f.otherVendor.id)).error?.code).toBe("MG409");
    const saved = await rpc(f.vendor.id);
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ qty_committed: 120, unit_cost_cents: 550, starts_on: "2026-01-01", ends_on: "2026-12-31", contract_no: "Revised" });
    expect(await balance(f)).toEqual({ ...before, qty_available: Number(before.qty_available) + 20 });
  });

  it.each(["create", "update"] as const)("serializes a concurrent %s link with identity edits in either order", async operation => {
    for (const first of ["link", "edit"] as const) {
      const f = await fixture();
      const po = operation === "update" ? await createOrder(f, false) : null;
      const linker = await staffSession(f.ctx.userId);
      const editor = await staffSession(f.ctx.userId);
      const observer = await pgSession();
      const lines = JSON.stringify([{ material_id: f.material.id, qty_ordered: 10, contract_id: f.contract.id }]);
      const link = () => po
        ? linker.query("select public.update_purchase_order($1,$2,$3,null,$4,$5)", [f.ctx.breweryId, po.id, f.vendor.id, lines, crypto.randomUUID()])
        : linker.query("select public.create_purchase_order($1,$2,null,null,$3,$4)", [f.ctx.breweryId, f.vendor.id, lines, crypto.randomUUID()]);
      const edit = () => editor.query("select public.upsert_material_contract($1,$2,$3,$4,100,500,null,null,null,$5)",
        [f.ctx.breweryId, f.contract.id, f.otherVendor.id, f.material.id, crypto.randomUUID()]);
      const [winner, waiter] = first === "link" ? [linker, editor] : [editor, linker];
      const { pid } = (await waiter.query("select pg_backend_pid() pid")).rows[0];
      await (first === "link" ? link() : edit());
      const pending = (first === "link" ? edit() : link()).then(() => null, error => error);
      await expect.poll(async () => (await observer.query("select cardinality(pg_blocking_pids($1)) > 0 as blocked", [pid])).rows[0].blocked,
        { timeout: 3000 }).toBe(true);
      await winner.query("commit");
      expect(await pending).toMatchObject({ code: "MG409" });
      await waiter.query("rollback");
      const contract = await admin.from("material_contracts").select("vendor_id, material_id").eq("id", f.contract.id).single();
      expect(contract.data).toEqual({ vendor_id: first === "link" ? f.vendor.id : f.otherVendor.id, material_id: f.material.id });
      const links = await admin.from("purchase_order_lines").select("material_id, purchase_orders(vendor_id)").eq("contract_id", f.contract.id);
      expect(links.data).toEqual(first === "link" ? [{ material_id: f.material.id, purchase_orders: { vendor_id: f.vendor.id } }] : []);
    }
  });
});
