import { expect, it } from "vitest";
import { makeBrewery, makeStaffCtx } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import type { Filing } from "@/lib/commands/compliance";
import "@/lib/commands/all";

it("finds an overlapping quarterly filing for a month without loading adjacent periods or another jurisdiction or tenant", async () => {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "sales");
  const quarter = { jurisdiction: "TTB", periodStart: "2020-01-01", periodEnd: "2020-03-31" };
  const filed = await runCommand("file_compliance_report", quarter, ctx) as Filing;
  await runCommand("file_compliance_report", { jurisdiction: "TTB", periodStart: "2020-04-01", periodEnd: "2020-04-30" }, ctx);
  await runCommand("file_compliance_report", { ...quarter, jurisdiction: "US-PA" }, ctx);
  const other = await makeStaffCtx((await makeBrewery()).id, "sales");
  await runCommand("file_compliance_report", quarter, other);

  const month = { jurisdiction: "TTB", periodStart: "2020-02-01", periodEnd: "2020-02-29" };
  const exact = await runCommand("list_compliance_reports", month, ctx) as { filings: Filing[] };
  expect(exact.filings).toEqual([]);
  const overlapping = await runCommand("list_compliance_reports", { ...month, overlapping: true }, ctx) as { filings: Filing[] };
  expect(overlapping.filings.map(row => row.id)).toEqual([filed.id]);
  expect(overlapping.filings[0]).not.toHaveProperty("figures");
  const boundary = await runCommand("list_compliance_reports", { jurisdiction: "TTB", periodStart: "2020-03-31", periodEnd: "2020-03-31", overlapping: true }, ctx) as { filings: Filing[] };
  expect(boundary.filings.map(row => row.id)).toEqual([filed.id]);
  await expect(runCommand("list_compliance_reports", { overlapping: true, periodStart: month.periodStart }, ctx)).rejects.toMatchObject({ status: 400 });
});
