// Keep workflow names, audit evidence, triage policy and maintenance branches here.
export const dashboard = { id: "documentation-health", title: "Documentation — Health & Status" };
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
export const trackedAlerts = new Map([
  ["Doc agent failing: documentation agent", "Customer guides"],
  ["Doc agent failing: http api agent", "HTTP API reference"],
  ["Doc agent failing: Dreaming", "Agent documentation"],
  ["Dreaming stale: no dream on main for 3+ days", "Agent documentation"],
  ["Dreaming stale: no dream on dev for 3+ days", "Agent documentation"],
]);
