const severityLabels = { P1: "severity: high", P2: "severity: medium", P3: "severity: low" };
const feedbackLabels = {
  confirmed: "confirmed",
  "false positive": "false-positive",
  duplicate: "duplicate",
  intentional: "intentional",
  deferred: "deferred",
  resolved: "resolved",
  regressed: "regressed",
};

function validateRepo(repo) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error("Expected owner/repository");
}

export function safeText(value) {
  return String(value)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, "[REDACTED]")
    .replace(/\b(password|secret|token|api[_-]?key)\s*[:=]\s*["']?[^\s"']+/gi, "$1=[REDACTED]")
    .replace(/:\/\/[^\s/:@]+:[^\s/@]+@/g, "://[REDACTED]@")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/@/g, "@\u200b")
    .replace(/[\\`*_\[\]()!#|]/g, "\\$&");
}

function words(value) {
  return value.toLowerCase().replace(/^\[p[0-4]\]\s*/, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function listIssues(gh, repo, search) {
  const args = ["issue", "list", "--repo", repo, "--state", "all", "--limit", search ? "1000" : "100", "--json", "number,title,body,author,labels"];
  if (search) args.push("--search", search);
  const issues = JSON.parse(gh(...args));
  // GitHub search cannot return more than 1,000 results. Never create on an incomplete search.
  if (search && issues.length >= 1000) throw new Error("Issue search is incomplete; narrow the finding keywords");
  return issues;
}

function decisions(issue) {
  const statuses = new Set();
  for (const label of issue.labels) {
    const match = label.name.toLowerCase().trim().match(/^dreaming:\s*(.+)$/);
    if (match && Object.hasOwn(feedbackLabels, match[1])) statuses.add(feedbackLabels[match[1]]);
  }
  if (statuses.size > 1) throw new Error(`Conflicting dreaming feedback labels on issue ${issue.number}`);
  return statuses.values().next().value;
}

function markerIds(finding) {
  return [finding.id, ...(finding.pairIds ?? finding.sourceIds ?? []), finding.priorId, finding.conceptId].filter(Boolean);
}

function matchIssue(issues, finding) {
  const markers = new Set(markerIds(finding).map(id => `<!-- dreaming:finding:${id} -->`));
  // Trust only the leading marker block, never a marker quoted in issue prose.
  const exact = issues.find(issue => {
    if (issue.author?.login !== "app/github-actions") return false;
    for (const line of issue.body?.split("\n", 4) ?? []) {
      if (!/^<!-- dreaming:finding:[a-f0-9]{64} -->$/.test(line)) break;
      if (markers.has(line)) return true;
    }
    return false;
  });
  if (exact) return exact;
  const concept = words(finding.concept);
  const title = words(finding.title);
  const specifics = title.split(" ").filter(word => word.length > 3 && !` ${concept} `.includes(` ${word} `));
  return issues.find(issue => {
    // The health issue lists every outstanding rule and concept; it's never a defect.
    // A different fingerprint is a different finding, even with similar wording.
    // Text alone never grants a contributor's issue authority over the ledger.
    if (issue.body?.includes("<!-- dreaming:") || !issue.labels.length) return false;
    const candidate = words(issue.title ?? "");
    const related = concept.includes(" ") && ` ${candidate} `.includes(` ${concept} `) &&
      specifics.some(word => ` ${candidate} `.includes(` ${word} `));
    const text = ` ${candidate} ${words(issue.body ?? "")} `;
    const referencesRule = text.includes(` ${words(finding.rule)} `) && text.includes(` ${concept} `);
    return ((title && candidate === title) || related || referencesRule) && decisions(issue);
  });
}

function issueBody(finding, head, repo) {
  const evidence = finding.evidence.map(({ path, line }) => {
    const url = `https://github.com/${repo}/blob/${head}/${path.split("/").map(encodeURIComponent).join("/")}#L${line}`;
    return `- [${safeText(path)}:${line}](${url})`;
  }).join("\n");
  return [
    [finding.id, ...(finding.pairIds ?? []), ...(finding.behaviorId === finding.id ? [finding.conceptId] : [])]
      .map(id => `<!-- dreaming:finding:${id} -->`).join("\n"),
    `Rule: ${safeText(finding.rule)} · Concept: ${safeText(finding.concept)} · Confidence: ${safeText(finding.confidence)}`,
    `## Impact\n${safeText(finding.impact)}`,
    `## Expected behavior\n${safeText(finding.expected)}`,
    `## Evidence at audited commit\n${evidence}`,
    `## Suggested correction\n${safeText(finding.fix)}`,
    `## Risk\n${safeText(finding.risk)}`,
    `## Acceptance\n${safeText(finding.acceptance)}`,
  ].join("\n\n");
}

export function publish({ findings, records, head, repo, limit, gh }) {
  validateRepo(repo);
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error("Expected an audited commit hash");
  if (!Number.isInteger(limit) || limit < 0) throw new Error("Expected a nonnegative issue limit");
  const eligible = findings.filter(finding => !finding.sensitive && Object.hasOwn(severityLabels, finding.severity));
  if (!eligible.length) return {};
  const branch = process.env.GITHUB_REF_NAME || gh("repo", "view", repo, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name").trim();
  function assertHead() {
    const current = gh("api", `repos/${repo}/commits/${encodeURIComponent(branch)}`, "--jq", ".sha").trim();
    if (current !== head) throw new Error("Audited branch moved; rerun the audit before publishing");
  }
  assertHead();
  const result = {};
  const linked = new Map(records.filter(record => record.issue).map(record => [record.id, record.issue]));
  let recent;
  let labels;
  let ordinaryCreated = 0;
  for (const finding of eligible) {
    if (Object.hasOwn(result, finding.id)) continue;
    if (linked.has(finding.id)) {
      result[finding.id] = linked.get(finding.id);
      continue;
    }
    const marked = markerIds(finding).flatMap(id => listIssues(gh, repo, id));
    const keywords = [finding.concept, finding.title].map(value => words(safeText(value)).slice(0, 95).trim())
      .filter(Boolean).map(term => `"${term}"`).join(" OR ");
    const searched = listIssues(gh, repo, keywords);
    const existing = matchIssue(marked, finding) ?? matchIssue(searched, finding);
    // Recent issues are not search-indexed: this catches retries immediately after creation.
    recent ??= listIssues(gh, repo);
    const match = existing ?? matchIssue(recent, finding);
    if (match) {
      result[finding.id] = match.number;
      continue;
    }
    if (finding.severity !== "P1" && ordinaryCreated >= limit) continue;
    if (!labels) labels = new Set(JSON.parse(gh("label", "list", "--repo", repo, "--limit", "1000", "--json", "name")).map(label => label.name));
    const label = severityLabels[finding.severity];
    if (!labels.has(label)) {
      assertHead();
      gh("label", "create", label, "--repo", repo, "--color", "D4C5F9", "--description", "Dreaming maintenance severity");
      labels.add(label);
    }
    assertHead();
    const title = `[${finding.severity}] ${safeText(finding.title).replace(/\s+/g, " ")}`.slice(0, 256);
    const body = issueBody(finding, head, repo);
    // Never blindly retry a write: a failed response can still mean GitHub created the issue.
    const output = gh("issue", "create", "--repo", repo, "--title", title, "--body", body, "--label", label).trim();
    const url = new URL(output);
    const matchNumber = url.pathname.match(/^\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]*)\/?$/);
    if (!matchNumber || matchNumber[1].toLowerCase() !== repo.toLowerCase()) throw new Error("Unexpected created issue URL");
    const number = Number(matchNumber[2]);
    result[finding.id] = number;
    if (finding.severity !== "P1") ordinaryCreated++;
  }
  return result;
}

export function feedback({ repo, records, gh, closed = new Set() }) {
  validateRepo(repo);
  const linked = records.filter(record => record.issue);
  if (!linked.length) return {};
  const issues = JSON.parse(gh("issue", "list", "--repo", repo, "--state", "all", "--limit", "1000", "--json", "number,state,labels"));
  const byNumber = new Map(issues.map(issue => [issue.number, issue]));
  const result = {};
  for (const record of linked) {
    if (!Number.isSafeInteger(record.issue) || record.issue < 1) throw new Error("Invalid linked issue number");
    if (!byNumber.has(record.issue)) {
      byNumber.set(record.issue, JSON.parse(gh("issue", "view", String(record.issue), "--repo", repo, "--json", "number,state,labels")));
    }
    const issue = byNumber.get(record.issue);
    const decision = decisions(issue);
    const isClosed = issue.state.toUpperCase() === "CLOSED";
    if (isClosed) closed.add(record.issue);
    // A stale label or unchanged closure cannot undo a subsequent review or recurrence.
    const compatible = !decision || decision === "confirmed" || decision === "resolved";
    if (record.status === "regressed" && compatible) continue;
    if (record.resolution && compatible) {
      if (!isClosed) result[record.id] = "reported";
    } else if (decision) result[record.id] = decision;
    else if (isClosed) result[record.id] = "closed";
    else if (record.status === "closed") result[record.id] = "reported";
  }
  return result;
}
