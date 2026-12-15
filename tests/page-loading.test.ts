import { existsSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps route transitions free of the removed loading skeleton", () => {
  expect(existsSync("app/(app)/loading.tsx")).toBe(false);
  expect(existsSync("components/mgr/views/page-loading.tsx")).toBe(false);
});
