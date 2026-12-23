// lib/mgr/api-reference.ts — renders the generated blocks of the HTTP API
// reference: one area's operations for content/docs/api/<area>.mdx, and the
// role matrix and error catalogue for content/docs/api/index.mdx. Fumadocs
// extracts each page's "On this page" tree from MDX headings at compile time,
// so a component cannot put an operation in the table of contents: each
// operation is a real `##` heading on its area's page. The reference is one
// page per area, not one page, because a single page carrying every operation
// compiled to a module large enough to exhaust `next dev`'s heap (#492).
// scripts/write-api-docs.ts writes these blocks and tests/api-docs.test.ts
// re-renders them to prove the files still match the registry.
import { apiOperations, areaOf, operationsInArea, API_AREAS, type ApiAreaSlug, type ApiOperation } from "@/lib/mgr/api-operations";
import { fieldsOf, sampleInput } from "@/lib/mgr/api-schema";
import { API_ERRORS } from "@/lib/mgr/api-errors";
import { STAFF_ROLES } from "@/lib/mgr/enums";

/** The MDX comments one area's generated operations sit between; prose outside is yours. */
export const opsStart = (key: string) => `{/* ops:${key} */}`;
export const opsEnd = (key: string) => `{/* end ops:${key} */}`;

/** The request body a caller sends: the envelope, with this operation's input. */
function exampleBody(o: ApiOperation, input: Record<string, unknown>) {
  const body: Record<string, unknown> = { ...(o.scope === "pretenant" ? {} : { breweryId: "00000000-0000-0000-0000-000000000000" }), name: o.name };
  // Only a write needs a client-generated request id; a query may omit it.
  if (o.kind === "command") body.requestId = "11111111-1111-1111-1111-111111111111";
  body.input = input;
  return JSON.stringify(body, null, 2);
}

const literalMdxText = (text: string) => text.replaceAll("{", "&#123;").replaceAll("}", "&#125;");

function renderOperation(o: ApiOperation) {
  const fields = fieldsOf(o.input);
  const parts = [`## ${o.name} [#${o.name}]`, `\`${o.kind}\` · ${o.roles}`, o.description ? literalMdxText(o.description) : ""];

  parts.push(
    fields.length > 0
      ? ["| Field | Type | Required |", "| --- | --- | --- |",
         ...fields.map((f) => `| \`${f.name}\` | ${f.type} | ${f.required ? "yes" : "no"} |`)].join("\n")
      : "Takes no input.",
  );

  const input = sampleInput(o.input);
  if (o.name === "provision_brewery") input.timezone = "America/New_York";
  const body = exampleBody(o, input);
  parts.push(
    ["```bash", `curl -X POST "$MGR_URL/api/command" \\`, `  -H 'content-type: application/json' \\`,
     `  -H "authorization: Bearer $MGR_TOKEN" \\`, `  -d '${body.replace(/\n\s*/g, " ")}'`, "```"].join("\n"),
  );
  return parts.filter(Boolean).join("\n\n");
}

export function renderArea(slug: ApiAreaSlug): string {
  return [opsStart(slug), ...operationsInArea(slug).map(renderOperation), opsEnd(slug)].join("\n\n") + "\n";
}

/** Every failure the endpoint can return, by status. */
export function renderErrors(): string {
  const rows = [...API_ERRORS].sort((a, b) => a.status - b.status || a.code.localeCompare(b.code));
  return [
    opsStart("errors"),
    "| Status | `code` | What happened | What to do |",
    "| --- | --- | --- | --- |",
    ...rows.map((e) => `| ${e.status} | \`${e.code}\` | ${e.meaning} | ${e.remedy} |`),
    opsEnd("errors"),
  ].join("\n") + "\n";
}

const ROLES = [...STAFF_ROLES, "customer"];

/** Which role may call which available operation, one row per operation. */
export function renderRoleMatrix(): string {
  const rows = apiOperations()
    .map((o) => {
      // `roles` is the registry's own value flattened to a string, and "any" is
      // one of its three shapes (StaffRole[] | "customer" | "any"). Matching it
      // by name alone would tick nothing and document an operation open to
      // everyone as callable by nobody.
      const roles = o.roles;
      const cells = ROLES.map((r) => (o.scope !== "pretenant" && (roles === "any" || roles.split(", ").includes(r)) ? "✓" : ""));
      const area = API_AREAS.find((a) => a.slug === areaOf(o.name));
      return `| \`${o.name}\` | ${area?.title ?? ""} | ${cells.join(" | ")} |`;
    });
  return [
    opsStart("roles"),
    `| Operation | Area | ${ROLES.join(" | ")} |`,
    `| --- | --- | ${ROLES.map(() => "---").join(" | ")} |`,
    ...rows,
    opsEnd("roles"),
  ].join("\n") + "\n";
}
