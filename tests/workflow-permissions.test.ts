import { expect, it } from "vitest";
import "@/lib/commands/all";
import { canRun, getCommandDefinition, type Ctx } from "@/lib/commands/registry";

it.each<[string, Ctx["roles"], boolean]>([
  ["get_order_email_status", ["sales"], true],
  ["get_order_email_status", ["admin"], true],
  ["get_order_email_status", ["warehouse"], false],
  ["record_taproom_count", ["admin"], true],
  ["record_taproom_count", ["warehouse"], true],
  ["record_taproom_count", ["brewer"], false],
  ["record_taproom_count", ["sales"], false],
  ["set_personal_quiet_hours", ["taproom"], false],
  ["set_personal_quiet_hours", ["taproom", "sales"], true],
  ["post_receipt_bill", ["sales", "admin"], true],
  ["post_receipt_bill", ["warehouse", "admin"], true],
  ["post_receipt_bill", ["sales", "warehouse"], false],
  ["post_receipt_bill", ["warehouse"], false],
  ["upsert_vessel", ["admin"], true],
  ["upsert_vessel", ["brewer"], false],
  ["delete_vessel", ["admin"], true],
  ["delete_vessel", ["brewer"], false],
])("%s with roles %j: allowed = %s", (name, roles, allowed) => {
  expect(canRun({ roles, breweryId: "brewery" } as Ctx, name)).toBe(allowed);
});

it("keeps tap intervals, variance and weekly counts available", () => {
  for (const name of ["tap_keg", "kick_keg", "swap_keg", "list_open_taps", "get_taproom_variance",
    "get_taproom_count_snapshot", "get_taproom_draft_projection", "list_taproom_counts", "get_taproom_count", "record_taproom_count"]) {
    expect(getCommandDefinition(name), name).toBeDefined();
  }
});
