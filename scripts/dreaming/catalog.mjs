export const catalogVersion = 1;

// Every reviewer runs on this exact model and effort. Audits record both, and
// changing either restarts the rolling calibration score.
export const model = 'claude-sonnet-5-6';
export const effort = 'high';

// IDs and versions are durable identity inputs. Change a rule's version when its
// meaning changes; add a new ID rather than reusing an unrelated retired ID.
export const rules = Object.freeze(Object.fromEntries([
  ["DUP-001", "Identical code", "Repeated implementations of the same behavior create independently maintained copies.", 2],
  ["DUP-002", "Duplicate domain rules", "One domain rule has conflicting or independently maintained implementations.", 2],
  ["DUP-003", "Duplicate helpers", "Equivalent helpers drift instead of sharing the existing owner.", 2],
  ["DUP-004", "Duplicate queries", "Equivalent data reads duplicate authorization, filtering, or projection rules.", 2],
  ["DUP-005", "Duplicate validators", "Repeated input rules can accept different values for the same operation.", 2],
  ["DUP-006", "Duplicate state", "Stored or mirrored state repeats a value already derivable from canonical state.", 1],
  ["DUP-007", "Duplicate components", "Equivalent UI controls or composites bypass an existing shared component.", 2],
  ["DUP-008", "Compatibility leftovers", "A completed cutover leaves obsolete aliases, shims, or parallel implementations.", 1],
  ["CON-001", "Calculation consistency", "The same domain calculation produces inconsistent results across callers.", 2],
  ["CON-002", "Precision consistency", "Rounding, storage precision, or numeric conversion changes a domain result.", 1],
  ["CON-003", "Date consistency", "Date boundaries, timezones, or calendar interpretation disagree for one concept.", 1],
  ["CON-004", "Status consistency", "Lifecycle states, transitions, or labels disagree with their canonical definition.", 1],
  ["CON-005", "Validation consistency", "A consumer accepts or rejects inputs differently from the authoritative contract.", 1],
  ["CON-006", "Permission consistency", "A permission or tenant boundary disagrees with the authoritative authorization rule.", 1],
  ["CON-007", "Unit consistency", "Storage, conversion, and input units disagree for the same quantity.", 1],
  ["CON-008", "Displayed versus stored values", "Displayed facts disagree with canonical stored quantities or their interpretation.", 1],
  ["CON-009", "Reporting inclusion", "A report omits or double-counts records contrary to its canonical inclusion rules.", 1],
  ["ARC-001", "Concept ownership", "Domain behavior lives outside its declared owner or bypasses its public boundary.", 1],
  ["ARC-002", "Query-owned filtering", "A page filters data that its authorized query should select, losing correctness or boundedness.", 1],
  ["ARC-003", "Shared controls", "A product control bypasses existing shared input, validation, or interaction behavior.", 1],
  ["ARC-004", "Single source of truth", "A consumer invents or independently stores facts owned by an existing source.", 1],
  ["ARC-005", "Dependencies", "An import crosses a declared boundary or unstable reactive dependencies cause repeated work or stale state.", 1],
  ["ARC-006", "Unnecessary abstraction", "An abstraction obscures behavior without an actual reuse or required variation.", 1],
  ["ARC-007", "Silent errors", "An error is swallowed or replaced by an unjustified success or fallback.", 1],
  ["ARC-008", "Obsolete code", "Unreachable or superseded code remains after all current consumers migrated.", 1],
  ["REL-001", "Reliability", "Failure, retry, concurrency, or partial completion loses or corrupts a user-visible result.", 1],
  ["PER-001", "Performance", "Avoidable queries, allocations, copying, or repeated computation materially affect a reachable path.", 1],
  ["DOC-001", "Documentation drift", "Published instructions or contracts contradict the implemented customer-visible behavior.", 2],
  ["REG-001", "Regression coverage", "A concrete reachable defect lacks a focused test that would catch its recurrence.", 1],
].map(([id, title, description, minimumEvidence]) => [id, Object.freeze({
  id, version: 1, title, description, minimumEvidence,
})])));
