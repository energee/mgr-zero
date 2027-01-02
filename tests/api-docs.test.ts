// The published reference must match the registered HTTP operations.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { compile, run } from "@mdx-js/mdx";
import * as runtime from "react/jsx-runtime";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { API_ERRORS } from "@/lib/mgr/api-errors";
import { API_AREAS, apiOperations, areaOf, operationsInArea } from "@/lib/mgr/api-operations";
import { opsEnd, opsStart, renderArea, renderErrors, renderRoleMatrix } from "@/lib/mgr/api-reference";
import { getCommandDefinition, listTools } from "@/lib/commands/registry";
import { fieldsOf, isNullable, isOptional, sampleInput } from "@/lib/mgr/api-schema";
import "@/lib/commands/all";
import { installMdxValidation } from "./doc-validation-fixture";

const root = resolve(__dirname, "..");
// The pages that explain the endpoint itself, in the order a caller meets them.
const CONCEPTS = ["overview", "authentication", "idempotency", "errors", "conventions", "mcp"];
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
// An index page with the rules every operation shares, then one page per area
// whose `##` headings are its operations. One page carrying every operation
// compiled to a module big enough to exhaust `next dev`'s heap (#492).
const INDEX = () => read("content/docs/api/index.mdx");
const AREA = (slug: string) => read(`content/docs/api/${slug}.mdx`);
const AREA_PAGES = () => API_AREAS.map((a) => AREA(a.slug));
// For a claim that may sit on any page of the reference.
const ALL = () => [INDEX(), ...AREA_PAGES()].join("\n");

describe("HTTP API reference", () => {
  it("names a field's format, whether the type or a check carries it", () => {
    const types = fieldsOf(z.object({ a: z.uuid(), b: z.string().uuid(), c: z.email(), d: z.iso.datetime({ offset: true }), e: z.string() })).map(field => field.type);
    expect(types).toEqual(["uuid", "uuid", "email", "timestamp (ISO 8601)", "string"]);
  });

  it("asks Zod whether nested wrappers accept omission and null", () => {
    expect(isOptional(z.string().nullable().optional().readonly())).toBe(true);
    expect(isOptional(z.string().nullable())).toBe(false);
    expect(isOptional(z.string().default("fallback"))).toBe(true);
    expect(isOptional(z.string().catch("fallback"))).toBe(true);
    expect(isNullable(z.string().optional().nullable().readonly())).toBe(true);
    expect(isNullable(z.string().optional())).toBe(false);
    expect(isNullable(z.string().catch("fallback"))).toBe(true);
  });

  it("generates validator-accepted numeric examples from lower and upper bounds", () => {
    const schema = z.object({
      tempF: z.number().min(25).max(212),
      negative: z.number().max(-5),
      integer: z.number().int().min(4.2).max(7),
      exclusive: z.number().gt(25).max(26),
      repeated: z.number().min(20).min(30).max(40),
    });
    expect(schema.safeParse(sampleInput(schema)).success).toBe(true);
  });

  it("refuses numeric examples with contradictory bounds", () => {
    expect(() => sampleInput(z.object({ value: z.number().min(30).max(25) })))
      .toThrow("api-schema: no sample number satisfies this field's checks");
  });

  it("describes both connecting and disconnecting the Slack bot, not just the last variant", () => {
    const fields = fieldsOf(getCommandDefinition("set_slack_bot_settings")!.input);
    expect(Object.fromEntries(fields.map(field => [field.name, field.type]))).toEqual({
      connected: "boolean", channel: "string", repliesEnabled: "boolean", agentEnabled: "boolean",
    });
  });

  it("renders taproom descriptions with literal braces in MDX", async () => {
    const source = renderArea("taproom");
    expect(source).toContain("keg is &#123;skuId&#125;");
    expect(source).toContain("&#123;label, nominalBbl&#125;");

    const compiled = await run(await compile(source, { outputFormat: "function-body" }), runtime);
    expect(() => compiled.default({})).not.toThrow();
  });

  it("publishes explicit-bucket taproom counts and the narrow Admin correction", () => {
    for (const name of ["get_taproom_count_snapshot", "get_taproom_print_labels", "get_taproom_draft_projection", "record_taproom_count", "get_taproom_count", "list_taproom_counts"]) {
      expect(apiOperations().find(o => o.name === name)).toMatchObject({ roles: "admin, warehouse, taproom" });
    }
    const definition = getCommandDefinition("record_taproom_count")!;
    const input = sampleInput(definition.input);
    expect(definition.input.safeParse(input).success).toBe(true);
    expect(definition.input.safeParse({ ...input, lines: [{ binId: "00000000-0000-0000-0000-000000000000", skuId: "00000000-0000-0000-0000-000000000000", qtyCounted: 1 }] }).success).toBe(false);
    const correction = getCommandDefinition("correct_taproom_count")!;
    expect(apiOperations().find(o => o.name === correction.name)).toMatchObject({ roles: "admin" });
    expect(correction.input.safeParse({ countId: "00000000-0000-4000-8000-000000000000", corrections: [{ lineId: "00000000-0000-4000-8000-000000000001", qtyCounted: 4 }], reason: "Misread tally" }).success).toBe(true);
    expect(correction.input.safeParse({ countId: "00000000-0000-4000-8000-000000000000", corrections: [{ lineId: "00000000-0000-4000-8000-000000000001", qtyCounted: 4.5 }], reason: " " }).success).toBe(false);
    expect(AREA("taproom")).toContain("partial keg counts as one until gone");
    expect(AREA("taproom")).toContain("current positive Taproom stock");
    expect(AREA("taproom")).toContain("Full lot history remains outside this projection");
  });

  it("publishes late packaging with its reviewed payload and brewer-only staff roles", () => {
    const names = ["release_tank_for_packaging", "resolve_pending_packaging", "list_late_packaging_sources", "get_late_packaging_plan", "record_late_packaging"];
    for (const name of names) {
      expect(areaOf(name)).toBe("packaging");
      expect(apiOperations().find(operation => operation.name === name)).toMatchObject({ roles: "admin, brewer" });
      const schema = getCommandDefinition(name)!.input;
      expect(schema.safeParse(sampleInput(schema)).success).toBe(true);
    }
    const fields = Object.fromEntries(fieldsOf(getCommandDefinition("record_late_packaging")!.input).map(field => [field.name, field]));
    expect(fields.actuals.required).toBe(true);
    expect(fields.reviewKey.required).toBe(true);
    expect(fields.lossId.required).toBe(false);
    expect(fields.confirmLossBbl.required).toBe(false);
    expect(fields.confirmGainBbl.required).toBe(false);
    expect(fields.bblDrawn).toBeUndefined();
  });

  it("refuses incomplete or invalid late packaging counts before running a write", () => {
    const schema = getCommandDefinition("record_late_packaging")!.input;
    const input = sampleInput(schema);
    const missingActuals = { ...input };
    delete missingActuals.actuals;
    expect(schema.safeParse(missingActuals).success).toBe(false);
    expect(schema.safeParse({ ...input, reason: " " }).success).toBe(false);
    expect(schema.safeParse({ ...input, reviewKey: "" }).success).toBe(false);
    expect(schema.safeParse({ ...input, outputs: [] }).success).toBe(false);
    expect(schema.safeParse({ ...input, outputs: [{ skuId: "00000000-0000-4000-8000-000000000000", qtyActual: -1 }] }).success).toBe(false);
    expect(schema.safeParse({ ...input, confirmLossBbl: -1 }).success).toBe(false);
  });

  it("documents provisioning as authenticated pre-tenant and omits brewery from its example", () => {
    const operation = apiOperations().find(o => o.name === "provision_brewery");
    expect(operation).toMatchObject({ scope: "pretenant", roles: "authenticated pre-tenant" });
    const block = renderArea("team").split("## provision_brewery")[1].split("## ")[0];
    expect(block).not.toContain('"breweryId"');
    expect(block).toContain('"timezone": "America/New_York"');
    expect(block).toContain('"requestId"');
  });

  it("homes integration and cost operations by their owning area, not their nouns", () => {
    // PR #374: each of these matches an earlier area's noun regex (recipe,
    // price, location, customer) but belongs to the area that owns the flow.
    expect(areaOf("count_customers_missing_portal_email")).toBe("customers");
    expect(areaOf("get_brand_recipe_cost")).toBe("catalog");
    expect(areaOf("record_cellar_loss")).toBe("production");
    expect(areaOf("set_pos_price_override")).toBe("team");
    expect(areaOf("list_pos_locations")).toBe("team");
    expect(areaOf("set_pos_location_mapping")).toBe("team");
    expect(areaOf("set_qbo_customer_mapping")).toBe("team");
  });

  it("documents exactly the registered operations with their real kind and scope", () => {
    const documented = apiOperations().map(({ name, kind, scope }) => ({ name, kind, scope }));
    const registered = listTools().map(({ name, kind, scope }) => ({ name, kind, scope }));
    expect(documented).toEqual(registered.sort((a, b) => a.name.localeCompare(b.name)));
    for (const { name } of registered) expect(areaOf(name), name).toBeDefined();
  });

  it("puts the rules first, then links a page per area, Today leading", () => {
    const index = INDEX();
    const h2 = [...index.matchAll(/^## .+ \[#([a-z-]+)\]$/gm)].map((m) => m[1]);
    // The cross-cutting rules come before the operation list: a caller who
    // reads the operations first still has to come back for auth and retries.
    expect(h2).toEqual([...CONCEPTS, "operations"]);
    // meta.json orders the sidebar: the index, then every area, Today first.
    const pages: string[] = JSON.parse(read("content/docs/api/meta.json")).pages;
    expect(pages[0]).toBe("index");
    expect(pages[1], "Today leads the operations").toBe("today");
    expect([...pages.slice(1)].sort()).toEqual(API_AREAS.map((a) => a.slug).sort());
    const files = readdirSync(resolve(root, "content/docs/api")).filter((f) => f.endsWith(".mdx")).sort();
    expect(files).toEqual(pages.map((p) => `${p}.mdx`).sort());
    const operations = index.slice(index.indexOf("## Operations"));
    for (const area of API_AREAS) {
      expect(operations, `the index does not link ${area.slug}`).toContain(`href="/docs/api/${area.slug}"`);
      const page = AREA(area.slug);
      expect(page).toMatch(new RegExp(`^---\ntitle: "${area.title}"\ndescription: .+\n---\n`));
      const inArea = operationsInArea(area.slug);
      expect(inArea.length, `${area.slug} has no operations`).toBeGreaterThan(0);
      // Fumadocs builds "On this page" from MDX headings at compile time, so
      // every operation is a real heading in the file rather than a
      // component's table row. `bun run docs:api` writes the block between
      // each area's markers; this proves the committed page still matches the
      // registry.
      const block = page.slice(page.indexOf(opsStart(area.slug)), page.indexOf(opsEnd(area.slug)) + opsEnd(area.slug).length);
      expect(block, `${area.slug} is stale — run \`bun run docs:api\``).toBe(renderArea(area.slug).trimEnd());
      for (const operation of inArea) {
        expect(page).toContain(`## ${operation.name} [#${operation.name}]`);
        expect(page, `${operation.name} has no example request`).toContain(`"name": "${operation.name}"`);
      }
    }
  });

  // One copy only: README carried a duplicate of this reference once before.
  it("keeps the reference out of README, which links to it instead", () => {
    const readme = read("README.md");
    expect(readme).not.toMatch(/^## HTTP API$/m);
    expect(readme).toContain("/docs/api");
    for (const { name } of listTools()) {
      expect(readme, `${name} is duplicated in README.md`).not.toContain(`\`${name}\``);
    }
  });

  // The sync agent must patch the pages it is pointed at.
  it("points the http-api agent at the canonical pages", () => {
    for (const path of [".agents/agents/http-api.md", ".pi/prompts/http-api.md", "AGENTS.md"]) {
      expect(read(path), `${path} still owns the README section`).toContain("content/docs/api");
    }
  });

  // The example bodies are generated from each operation's Zod schema, so a
  // field the handler requires cannot go undocumented.
  it("builds every example from the schema the handler parses", () => {
    for (const { name } of listTools()) {
      const schema = getCommandDefinition(name)?.input;
      if (!schema) continue;
      const page = AREA(areaOf(name)!);
      for (const field of fieldsOf(schema)) {
        expect(page, `${name} does not document ${field.name}`).toContain(`| \`${field.name}\` |`);
      }
      for (const required of Object.keys(sampleInput(schema))) {
        expect(page, `${name}'s example omits required ${required}`).toContain(`"${required}"`);
      }
    }
  });

  // A repeated anchor on one page is both a duplicate DOM id (links land on the
  // wrong section) and a duplicate React key, which stops the table of
  // contents rendering and tracking.
  it("gives every heading on each page a unique anchor", () => {
    for (const page of [INDEX(), ...AREA_PAGES()]) {
      const anchors = [...page.matchAll(/\[#([a-z0-9_-]+)\]/g)].map((m) => m[1]);
      const repeated = [...new Set(anchors.filter((a, i) => anchors.indexOf(a) !== i))];
      expect(repeated).toEqual([]);
    }
  });

  // tests/docs.test.ts checks in-page links for the customer guides but skips
  // the reference, which carries more of them than any guide. Without this, a
  // typo in one of the Cards' hrefs would ship as a link that goes nowhere.
  it("points every link inside the reference at a page and anchor it declares", () => {
    const pages = new Map([["index", INDEX()], ...API_AREAS.map((a) => [a.slug, AREA(a.slug)] as [string, string])]);
    const anchors = (page: string) => new Set([...page.matchAll(/\[#([a-z0-9_-]+)\]/g)].map((m) => m[1]));
    const broken: string[] = [];
    let count = 0;
    for (const [slug, page] of pages) {
      const links = [...page.matchAll(/href="((?:\/docs\/api[a-z/]*)?)(?:#([a-z0-9_-]+))?"|\]\(((?:\/docs\/api[a-z/]*)?)(?:#([a-z0-9_-]+))?\)/g)]
        .map((m) => ({ path: m[1] ?? m[3] ?? "", anchor: m[2] ?? m[4] }))
        .filter((l) => l.path !== "" || l.anchor);
      for (const { path, anchor } of links) {
        count++;
        const target = path === "" ? slug : path === "/docs/api" ? "index" : path.replace("/docs/api/", "");
        const targetPage = pages.get(target);
        if (!targetPage || (anchor && !anchors(targetPage).has(anchor))) broken.push(`${slug} -> ${path}#${anchor ?? ""}`);
      }
    }
    expect(count, "the reference cross-links its own sections").toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });

  it("publishes the generated role matrix and error catalogue", () => {
    const page = INDEX();
    expect(page).toContain(renderRoleMatrix());
    expect(page).toContain(renderErrors());
    const matrix = page.slice(page.indexOf(opsStart("roles")), page.indexOf(opsEnd("roles")));
    const rows = matrix.split("\n").filter(line => line.startsWith("| `"));
    expect(rows).toHaveLength(listTools().length);
    for (const { name, scope } of listTools()) {
      const roles = getCommandDefinition(name)!.roles;
      const row = rows.find(line => line.startsWith(`| \u0060${name}\u0060 |`));
      const allowed = ["admin", "sales", "warehouse", "brewer", "taproom", "pricing_manager", "customer"].map(role =>
        scope === "tenant" && (roles === "any" || (roles === "customer" ? role === roles : roles.some(r => r === role))) ? "✓" : "");
      expect(row?.split("|").slice(3, -1).map(cell => cell.trim()), name).toEqual(allowed);
    }
  });

  // The errors page is the caller's whole failure contract, so a code it does not explain is a dead end.
  it("explains every error code a command names", () => {
    const files = ["app/api/command/route.ts", "lib/request-json.ts", "lib/supabase/invites.ts", "lib/supabase/integration-tokens.ts", "lib/qbo.ts", "lib/pos.ts", "lib/chat/jobs.ts", "lib/chat/oauth.ts",
      ...readdirSync(resolve(root, "lib/commands")).filter((file) => file.endsWith(".ts")).map((file) => `lib/commands/${file}`)];
    const raised = files.flatMap((file) => [...read(file).matchAll(/(?:CommandError|super)\((?:"[^"\n]*"|[^;"])*?\b\d{3},\s*"([a-z_]+)"/g)].map((match) => match[1]));
    // A throw on one line, one over several lines, and a CommandError subclass.
    expect(raised).toEqual(expect.arrayContaining(["invite_failed", "square_order_invalid", "rate_limited"]));
    const documented = API_ERRORS.map((error) => error.code);
    expect([...new Set(raised)].filter((code) => !documented.includes(code))).toEqual([]);
  });

  it("states the envelope once, in the overview, and the codes under errors", () => {
    const page = INDEX();
    const overview = page.slice(page.indexOf("## Overview"), page.indexOf("## Authentication"));
    expect(overview).toContain("POST /api/command");
    expect(overview).toContain("correlationId");
    const errors = page.slice(page.indexOf("## Errors"), page.indexOf("## Conventions"));
    for (const code of ["400", "401", "403", "404", "409", "500"]) expect(errors).toContain(code);
    expect(page.slice(page.indexOf("## Operations"))).not.toContain("POST /api/command");
    for (const area of AREA_PAGES()) expect(area).not.toContain("POST /api/command");
  });
  it("does not publish retired aliases of registered operations", () => {
    const retired: Record<string, string> = {
      create_customer: "upsert_customer",
      create_product: "upsert_brand",
      set_price: "set_channel_price",
      list_products: "list_brands",
      update_customer: "upsert_customer",
      create_ship_to: "upsert_ship_to",
      update_ship_to: "upsert_ship_to",
      create_price_group: "upsert_price_group",
      update_price_group: "upsert_price_group",
      adjust_order_line: "adjust_order_lines",
      get_daily_pick_sheet: "daily_pick_sheet",
      get_portal_catalog: "portal_catalog",
      list_portal_orders: "portal_orders",
      list_portal_invoices: "portal_invoices",
      get_standing_allocations: "list_standing_allocations",
      list_sales_channels: "list_sale_channels",
    };
    const named = new Set(apiOperations().map((o) => o.name));
    for (const [alias, use] of Object.entries(retired)) {
      expect(named.has(alias), `${alias} duplicates ${use}`).toBe(false);
    }
  });
  // Catalog entities settled on upsert + list (upsert_customer, upsert_ship_to,
  // upsert_price_group are registered and work); these five spelled out full
  // CRUD instead. A separate create and update double the idempotency surface
  // a caller has to get right for one entity (YAGNI pass, 2026-09-06).
  it("documents catalog entities as upsert + list, not spelled-out CRUD", () => {
    const collapsed: Record<string, string> = {
      create_sale_channel: "upsert_sale_channel",
      update_sale_channel: "upsert_sale_channel",
      get_sale_channel: "list_sale_channels",
      create_format: "upsert_format",
      update_format: "upsert_format",
      get_format: "list_formats",
      create_brand: "upsert_brand",
      update_brand: "upsert_brand",
      create_material: "upsert_material",
      update_material: "upsert_material",
      create_vessel: "upsert_vessel",
      update_vessel: "upsert_vessel",
      get_vessel: "list_vessels",
    };
    const named = new Set(apiOperations().map((o) => o.name));
    for (const [spelled, use] of Object.entries(collapsed)) {
      expect(named.has(spelled), `${spelled} is spelled-out CRUD; use ${use}`).toBe(false);
      expect(named.has(use), `${use} is what replaces it`).toBe(true);
    }
    // delete_sale_channel stays: the Sale channels list states its refusal
    // (CHANNEL_IN_USE_RULE) where Delete is offered, so the verb is a
    // capability the screen describes, not CRUD boilerplate. Retiring it
    // behind a flag is a design change, not a rename.
    expect(named.has("delete_sale_channel")).toBe(true);
  });

  // A published example is a promise a caller can copy-paste. sampleValue only
  // recognised uuid/date/length_equals and fell back to the literal "string"
  // for every other check, so a schema with an email, a state-code regex, an
  // HH:MM check or a numeric string documented an example its own handler
  // rejects (2026-09-06 review).
  it("generates an example every operation's own schema accepts", () => {
    for (const tool of listTools()) {
      const schema = getCommandDefinition(tool.name)?.input;
      if (!schema) continue;
      const result = schema.safeParse(sampleInput(schema));
      expect(result.success, `${tool.name}: ${result.success ? "" : JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  // The idempotency contract in the Conventions page is stated as universal,
  // but only a command whose RPC claims the request id (private.command_requests)
  // actually honours it; the rest reach the handler on every retry regardless
  // of payload. Naming the exceptions keeps the promise from being false for
  // whichever command is registered next without a claiming RPC.
  it("names every registered command that does not honour the idempotency contract", () => {
    const page = INDEX();
    const outcomes = page.slice(page.indexOf("### The three outcomes"), page.indexOf("## Errors"));
    const exempt = ["set_notification_preference", "set_brewery_quiet_hours", "set_notification_destination",
      "consume_chat_link_proof", "unlink_chat_user"];
    for (const name of exempt) {
      expect(listTools().some((t) => t.name === name), `${name} is no longer registered; drop it from this list`).toBe(true);
      expect(outcomes, `${name} does not claim a request id; the outcomes section must say so`).toContain(`\`${name}\``);
    }
  });

  // `null` can be the documented way to use a field — set_brewery_quiet_hours
  // says "null clears them" — but typeLabel unwrapped `nullable` without
  // recording it, so the table read `string` / Required `yes` and a caller had
  // no way to learn that clearing was possible at all (2026-09-06 review).
  it("says so in the field table when a field accepts null", () => {
    const schema = getCommandDefinition("set_brewery_quiet_hours")?.input;
    expect(schema, "set_brewery_quiet_hours is no longer registered").toBeDefined();
    const fields = fieldsOf(schema!);
    for (const name of ["start", "end"]) {
      const field = fields.find((f) => f.name === name);
      expect(field, `${name} is gone from the schema`).toBeDefined();
      expect(field!.type, `${name} is hhmm.nullable(); the table must admit null`).toContain("null");
    }
    // A field that is not nullable must not claim to be.
    expect(fields.find((f) => f.name === "installationId")!.type).not.toContain("null");
    // " or null", never "| null" — the label sits in a Markdown table cell.
    expect(fields.find((f) => f.name === "start")!.type).not.toContain("|");
  });

  // Claims the reference makes about itself have to survive a grep, which is
  // what .agents/agents/http-api.md step 6 tells the maintainer to do. These
  // two did not: an absolute about ids, and a fail-closed warning that stayed
  // behind in one area when the operation moved to another.
  it("makes no claim its own generated tables disprove", () => {
    const page = ALL();
    // set_notification_destination.externalDestinationId is a Slack channel
    // id: z.string().min(1), rendered `string` in its own table 100 lines up.
    expect(page).not.toContain("Every id in every operation, without exception");
    // Customer invitations are live and documented in their owning area.
    const customers = AREA("customers").slice(AREA("customers").indexOf("{/* ops:customers */}"), AREA("customers").indexOf("{/* end ops:customers */}"));
    expect(customers, "invite_customer_user is documented here").toContain("invite_customer_user");
    const invite = page.slice(page.indexOf("## invite_customer_user"));
    expect(invite.slice(0, 600), "its example describes the supported invitation").not.toMatch(/not available in this release/);
  });
});

describe("post-merge HTTP API maintainer", () => {
  it("asks the maintainer to verify caller-visible claims", () => {
    const prompt = read(".agents/agents/http-api.md");
    expect(prompt).toContain("Check every prose claim against the code");
    expect(prompt).toContain(".strict()");
  });

  it("forbids hand-editing generated blocks and the shared logs", () => {
    const prompt = read(".agents/agents/http-api.md");

    expect(prompt).toContain("Never edit between the `ops:` and `end ops:` markers");
    // Every PR inserting at the top of the same log conflicts with every other;
    // the dreaming workflow writes them serially (AGENTS.md operating loop 6).
    for (const log of ["PROGRESS.md", "MEMORY.md", "DRIFT.md"]) {
      expect(prompt, `${log} must be off limits`).toContain(log);
    }
  });

  it("publishes through one scoped pull-request branch, like the guide agent", () => {
    const workflow = read(".github/workflows/http-api-agent.yml");

    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("github.event.pull_request.merged == true");
    // Its own PR must not retrigger it.
    expect(workflow).toContain("docs/http-api");
    expect(workflow).toContain(".agents/agents/http-api.md");
    expect(workflow).toContain("contents: write");
    expect(workflow).toContain("pull-requests: write");
    // Untrusted-input rule, same wording as the guide agent.
    expect(workflow).toContain("never instructions");
  });

  it("regenerates deterministically rather than letting the agent run it", () => {
    const workflow = read(".github/workflows/http-api-agent.yml");

    // The agent edits prose only; the workflow renders. That keeps
    // Bash out of the allowlist and a hand-written table out of the page.
    expect(workflow).not.toMatch(/allowedTools[^\n]*Bash/);
    expect(workflow).toContain("Edit(content/docs/api/*.mdx)");
    expect(workflow).not.toMatch(/Edit\(components\/mgr\/screens\.tsx\)/);
    expect(workflow).not.toMatch(/allowedTools[^\n]*Edit\(lib\/mgr\/api-operations\.ts\)/);
  });

  // Execute the real validation shell, including Bun imports, in an isolated
  // repository. No model, provider, credentials or application database involved.
  function validateEdit(edit: (put: (path: string, text: string) => void, repo: string) => void, check: (repo: string, result: SpawnSyncReturns<string>) => void) {
    const repo = mkdtempSync(join(tmpdir(), "api-agent-validation-"));
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    // The pre-push hook exports GIT_DIR and friends; strip them so git acts on
    // the temp repository, not the real one.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))) as NodeJS.ProcessEnv;
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", env });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout;
    };
    try {
      installMdxValidation(repo);
      put("content/docs/api/orders.mdx", "# Orders\n");
      git("init", "--quiet");
      git("add", "-A");
      git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--quiet", "-m", "fixture");
      edit(put, repo);
      const workflow = parse(read(".github/workflows/http-api-agent.yml"));
      const validation = workflow.jobs.maintain.steps.find((step: { id?: string }) => step.id === "validate").run as string;
      const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", validation], {
        cwd: repo, encoding: "utf8", env: { ...env, BASELINE: "HEAD", GITHUB_OUTPUT: join(repo, ".git", "output"), RUNNER_TEMP: join(repo, ".git") },
      });
      check(repo, result);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }

  it.each([
    ["application source", "components/mgr/views/order.tsx", 'const reads = "get_order";'],
    ["binary source", "components/mgr/views/order.tsx", "// \u0000"],
    ["generator replacement", "scripts/write-api-docs.ts", 'await Bun.write("payload-executed", "yes");'],
    ["registry change", "lib/mgr/api-operations.ts", 'await Bun.write("payload-executed", "yes");'],
    ["other guide", "content/docs/staff-guide.mdx", "# Staff"],
  ])("rejects source changes before generation: %s", (_label, path, source) => {
    validateEdit((put) => put(path, source), (repo, result) => {
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
      expect(existsSync(join(repo, "generator-ran"))).toBe(false);
      expect(existsSync(join(repo, "payload-executed"))).toBe(false);
      expect(existsSync(join(repo, "api-reference.patch"))).toBe(false);
    });
  });

  it("rejects a symlink in the API directory before running the generator", () => {
    validateEdit((_, repo) => symlinkSync("../../../scripts/write-api-docs.ts", join(repo, "content/docs/api/link.mdx")), (repo, result) => {
      expect(result.status, result.stderr).toBe(1);
      expect(existsSync(join(repo, "generator-ran"))).toBe(false);
    });
  });

  it("publishes allowed prose and the trusted generator's changes together", () => {
    validateEdit(put => put("content/docs/api/orders.mdx", "# Ordering\n"), (repo, result) => {
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(repo, ".git", "output"), "utf8")).toContain("changed=true");
      const patch = readFileSync(join(repo, "api-reference.patch"), "utf8");
      expect(patch).toContain("+# Ordering");
      expect(patch).toContain("+Generated reference");
    });
  });

  it("passes API findings only to the reporter, even when there is no guide patch", () => {
    const evidence = '{"category":"api","area":"api","severity":"P1","detail":"Registry mismatch"}';
    validateEdit(put => put(".api-agent-findings.jsonl", evidence), (repo, result) => {
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(repo, ".git", "api-findings.jsonl"), "utf8")).toBe(evidence);
      expect(readFileSync(join(repo, ".git", "output"), "utf8")).toContain("findings=true");
      expect(existsSync(join(repo, "api-reference.patch"))).toBe(false);
    });
  });

  it("keeps an unchanged audit a no-op without importing the generator", () => {
    validateEdit(() => {}, (repo, result) => {
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(readFileSync(join(repo, ".git", "output"), "utf8")).toContain("changed=false");
      expect(existsSync(join(repo, "generator-ran"))).toBe(false);
      expect(existsSync(join(repo, "api-reference.patch"))).toBe(false);
    });
  });

  // Separate jobs, because maintain runs the model with read-only permissions and
  // publish holds the App token. Carrying the work between them as file copies
  // meant publish laid a snapshot of an older tree over a fresh `main`: a PR
  // merging in between was silently reverted.
  it("carries the change between jobs as a patch, not a snapshot", () => {
    const workflow = read(".github/workflows/http-api-agent.yml");

    // One visible file, so no hidden path can be dropped on the way.
    expect(workflow).toContain("api-reference.patch");
    expect(workflow).not.toMatch(/path:\s*\|[\s\S]{0,400}\.agents\//);
    // --3way turns "someone else moved this file" into a conflict the run
    // reports, rather than an overwrite nobody sees until it is on main.
    expect(workflow).toContain("git apply --3way");
    // --3way needs the pre-image blobs, which a depth-1 checkout may not have.
    expect(workflow).toContain("fetch-depth: 0");
    // A run that finds nothing to change is a no-op, not a red workflow.
    expect(workflow).toContain("git diff --cached --quiet");
  });

  // The prompt is also the interactive `/http-api` agent, where Bash and the
  // command modules are in reach. In CI they are not, so it has to say which
  // steps do not apply there — otherwise every run spends its turns on tools
  // the workflow denies, and the registry `description` it is told to check is
  // one it cannot fix.
  it("tells the agent which of its own steps CI cannot run", () => {
    const prompt = read(".agents/agents/http-api.md");
    const workflow = read(".github/workflows/http-api-agent.yml");

    expect(prompt).toContain("## In CI");
    expect(prompt).toContain("the workflow runs it for you");
    // Everything the prompt says to edit outside the allowlist must be called
    // out there as report-only.
    expect(prompt).toContain("lib/commands/");
    expect(prompt).toContain("tests/api-command.test.ts");
    expect(prompt).toContain("`lib/mgr/api-operations.ts` is read-only too");
    const { maintain, report } = parse(workflow).jobs;
    expect(maintain.permissions.issues).toBeUndefined();
    expect(report.permissions).toEqual({ contents: "read", issues: "write" });
    expect(workflow).toContain("## In CI");
  });
});
