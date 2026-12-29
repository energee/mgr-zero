// Keep workflow names, audit evidence, triage policy and maintenance branches here.
export const dashboard = { id: "documentation-health", title: "Documentation: Health & Status" };
export const workflows = {
  guides: { file: "documentation-agent.yml", name: "documentation agent" },
  api: { file: "http-api-agent.yml", name: "http api agent" },
  dreaming: { file: "dreaming.yml", name: "Dreaming" },
  watch: { file: "doc-agent-watch.yml", name: "doc agent watch" },
};
export const auditSteps = {
  guides: ["Maintain customer documentation", "Verify full guide coverage", "Validate the generated guide"],
  api: ["Maintain the HTTP API reference", "Validate the maintained reference"],
};
export const historyChecks = ["Verify historical comparisons", "Verify historical retry"];
export const accuracyChecks = [
  ["Verify guide accuracy evidence", "Verify retried guide citations"],
  ["Verify repaired guide accuracy evidence", "Verify retried repaired guide citations"],
  ["Require final guide accuracy evidence", "Require verified final citations"],
];
export const guideAreas = ["sales", "fulfillment", "stock", "production", "administration", "portal"] as const;
const coverageRetries = ["Retry outstanding historical comparisons", ...guideAreas.map(area => `Retry outstanding ${area} routes`)];
const accuracyRetries = ["Retry unsupported guide citations", "Retry unsupported repaired guide citations", "Retry unsupported final guide citations"];
// Older runs separated the reviewer call from the evidence check.
export const targetedRetries = [...coverageRetries, ...accuracyRetries, ...accuracyChecks.map(([, retry]) => retry)];
export const heldBackCheck = "Recheck the guide without held-back changes";
export const auditStages = {
  guides: {
    label: "Guides",
    coverage: [...historyChecks, ...coverageRetries, "Require historical audit success when sampled", ...auditSteps.guides.slice(0, 2),
      ...guideAreas.map(area => `Verify ${area} retry`),
      ...guideAreas.filter(area => area !== "portal").map(area => `Verify ${area} coverage`)],
    validation: [auditSteps.guides[2], "Recheck the guide after repair", "Require a passing guide after the final repair", heldBackCheck],
    repair: ["Repair guide validation failures", "Repair guide validation failures one last time"],
  },
  api: {
    label: "API",
    coverage: [auditSteps.api[0]],
    validation: [auditSteps.api[1], "Recheck the API reference after repair", "Require a passing reference after the final repair"],
    repair: ["Repair API reference validation failures", "Repair API reference validation failures one last time"],
  },
};
export const accuracySteps = [...accuracyChecks.flat(), ...accuracyRetries, "Independently review changed guide instructions",
  "Review the repaired instructions from scratch", "Review the final instructions from scratch"];
export const schedule = { dayUTC: 1, hourUTC: 10, staleDays: 9 };
export const dailyTriageTitle = "Daily documentation triage";
export const maintenanceBranches = new Map([
  ["documentation/user-guide", "Customer guides"], ["docs/http-api", "HTTP API reference"], ["dreaming/main", "Agent documentation"],
]);
export const documentNames = new Map([
  ["content/docs/staff-guide.mdx", "Staff guide"], ["content/docs/portal-guide.mdx", "Portal guide"],
  ["content/docs/index.mdx", "Guide index"], ["README.md", "README"],
  [".agents/MEMORY.md", "Decisions"], [".agents/PROGRESS.md", "Progress"],
  [".agents/DRIFT.md", "Drift"], ["AGENTS.md", "Agent rules"], ["TODO.md", "Roadmap"],
  ["content/docs/api/index.mdx", "HTTP API · Overview"], ["content/docs/api/today.mdx", "HTTP API · Today"],
  ["content/docs/api/team.mdx", "HTTP API · Team"], ["content/docs/api/inventory.mdx", "HTTP API · Inventory"],
  ["content/docs/api/customers.mdx", "HTTP API · Customers"], ["content/docs/api/orders.mdx", "HTTP API · Orders"],
  ["content/docs/api/delivery.mdx", "HTTP API · Delivery"], ["content/docs/api/taproom.mdx", "HTTP API · Taproom"],
  ["content/docs/api/packaging.mdx", "HTTP API · Packaging"], ["content/docs/api/catalog.mdx", "HTTP API · Catalog"],
  ["content/docs/api/production.mdx", "HTTP API · Production"], ["content/docs/api/purchasing.mdx", "HTTP API · Purchasing"],
  ["content/docs/api/compliance.mdx", "HTTP API · Compliance"], ["content/docs/api/portal.mdx", "HTTP API · Portal"],
]);
export const severity = [
  { name: "Dangerous misinformation", days: 1 },
  { name: "Incorrect instructions affecting outcomes", days: 3 },
  { name: "Missing, conflicting or outdated material", days: 14 },
  { name: "Minor inaccuracies or cleanup", days: 30 },
  { name: "Informational", days: null },
];
export const categories = new Map([
  ["missing", "Missing documentation"], ["outdated", "Outdated documentation"],
  ["contradiction", "Contradicts implemented behavior"], ["duplicate", "Duplicate or redundant documentation"],
  ["link", "Broken links and references"], ["customer", "Undocumented customer-visible changes"],
  ["api", "API documentation discrepancies"], ["workflow", "Documentation workflow failures"],
]);
export const areas = new Map([
  ["staff", "Staff guide"], ["portal", "Portal guide"], ["chooser", "Guide index"],
  ["integrations", "Integrations guide"], ["api", "HTTP API reference"], ["operations", "Runbooks"],
  ["readme", "README"], ["agents", "Agent documentation"],
]);
const trackedAlerts = new Map([
  ["Doc agent failing: documentation agent", "Customer guides"],
  ["Doc agent failing: Full guide audit", "Customer guides"],
  ["Doc agent failing: Full API audit", "HTTP API reference"],
  ["Doc agent failing: Daily documentation triage", "Documentation triage"],
  ["Doc agent failing: http api agent", "HTTP API reference"],
  ["Doc agent failing: Dreaming", "Agent documentation"],
  ["Dreaming stale: no dream on main for 3+ days", "Agent documentation"],
  ["Dreaming stale: no dream on dev for 3+ days", "Agent documentation"],
]);

const docCauses = ["workflow", "backlog", "maintenance", "pending corrections", "audit", "writer", "validation",
  "held-back validation", "accuracy", "publication", "report"] as const;
export type DocCause = typeof docCauses[number];
export function docAlertTitle(name: string, cause: DocCause) {
  return `Doc agent failing: ${name} / ${cause}`;
}

for (const { name } of [workflows.guides, workflows.api, workflows.dreaming]) {
  const area = trackedAlerts.get(`Doc agent failing: ${name}`)!;
  for (const cause of docCauses) trackedAlerts.set(docAlertTitle(name, cause), area);
}

export function trackedAlertArea(title: string) {
  if (/^Doc agent failing: Document changes from PR #\d+$/.test(title)) return "Customer guides";
  if (/^Doc agent failing: Document API changes from PR #\d+$/.test(title)) return "HTTP API reference";
  return trackedAlerts.get(title);
}
