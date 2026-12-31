// tests/qbo-customer-schema.test.ts — one QuickBooks customer links to at most
// one MGR customer per brewery and realm.
import { describe, it, expect } from "vitest";
import { admin, makeBrewery, seedCustomer } from "./helpers";

async function fresh() {
  const breweryId = (await makeBrewery()).id;
  return { breweryId, customerId: (await seedCustomer(breweryId)).customerId };
}

describe("QuickBooks customer link", () => {
  it("links one QuickBooks customer to at most one MGR customer per brewery and realm", async () => {
    const { breweryId, customerId } = await fresh();
    const second = (await seedCustomer(breweryId, { name: "Second" })).customerId;
    const link = (id: string, realm: string | null) =>
      admin.from("customers").update({ qbo_customer_id: "q1", qbo_realm_id: realm }).eq("id", id);
    expect((await link(customerId, "r1")).error).toBeNull();
    expect((await link(second, "r1")).error?.code).toBe("23505");
    expect((await link(second, "r2")).error).toBeNull();
    // Same QBO id and realm in a different brewery is a different mapping.
    const other = await fresh();
    expect((await link(other.customerId, "r1")).error).toBeNull();
  });

  it("leaves legacy rows with a null realm outside the scoped uniqueness", async () => {
    const { breweryId, customerId } = await fresh();
    const second = (await seedCustomer(breweryId, { name: "Second" })).customerId;
    for (const id of [customerId, second]) {
      const { error } = await admin.from("customers").update({ qbo_customer_id: "legacy", qbo_realm_id: null }).eq("id", id);
      expect(error).toBeNull();
    }
  });
});
