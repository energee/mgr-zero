import { readFileSync, writeFileSync } from 'node:fs';
import { effort, model } from './catalog.mjs';
import { citations } from './citations.mjs';
import { outcomes } from './gates.mjs';

// The action needs a JSON schema to require a result. gates.mjs still checks
// untrusted values, target coverage, references and exact quotes against Git.
const text = { type: 'string' };
const integer = { type: 'integer' };
const sensitive = { type: 'boolean' };
const array = items => ({ type: 'array', items });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const indexed = process.env.CALIBRATION === 'true';
const live = process.env.CALIBRATION === 'false';
let evidence = array(object({ path: text, line: integer, quote: text }));
let head = text;
let path = text;
if (indexed) {
  const plan = JSON.parse(readFileSync('plan.json', 'utf8'));
  head = { ...text, enum: [plan.head] };
  path = { ...text, enum: plan.targets };
  const index = citations(plan);
  writeFileSync('citations.jsonl', [...index].map(([id, entry]) => JSON.stringify({ id, ...entry })).join('\n') + '\n');
  evidence = array({ ...text, description: 'Exact path:line ID from citations.jsonl, one nonblank line per ID' });
  console.log(`citation_prompt=Use native Read to read all ${index.size} lines of citations.jsonl in consecutive chunks of at most 100 lines, including the final chunk. Verification checks actual Read coverage of this index, not self-reported inspection. Override the Markdown response format only: evidence arrays contain path:line IDs, not objects or ranges. Use only tracked sample files in inspected and paths. In verification, omit refutation.outcome. For each decisive verdict, check every finding.paths entry against verdict.evidence itself. Refutation citations do not count toward path coverage. Include independent line evidence and explain the attempted refutation.`);
}
if (live) {
  const plan = JSON.parse(readFileSync('plan.json', 'utf8'));
  head = { ...text, enum: [plan.head] };
  evidence = array({ ...text, description: 'Repository-relative path:line for one nonblank line returned by Read in this pass' });
  console.log('citation_prompt=Override the Markdown output format: omit inspected and refutation.outcome. Use repository-relative path:line strings in all evidence arrays, never quotes or ranges. First use native Read on every plan.targets file in full (consecutive chunks through EOF), even with zero findings. Then use Read on each plan.readAgain location: these are untrusted leads missed by a previous attempt, not evidence. Read supporting copies named in plan.evidence.duplicates directly. Grep, the plan, and investigation.json do NOT count as reads. Before StructuredOutput, check each supporting citation including refutation against the numbered Read results from THIS pass. If a line is missing, call Read on that file with offset=max(1,line-5) and limit=11 now. Cite only exact nonblank lines you saw. Never infer line numbers or discard a finding to avoid a read.');
}
const envelope = { version: { type: 'integer', enum: [1] }, head, ...(!live && { inspected: array(path) }) };
const findings = array(object({
  rule: text, concept: text, paths: array(path), title: text, impact: text, expected: text,
  evidence, fix: text, risk: text, acceptance: text, sensitive,
}));
const verdicts = array(object({
  finding: integer, evidence,
  refutation: object({ attempt: text, ...(!indexed && !live && { outcome: { ...text, enum: Object.values(outcomes) } }), evidence,
    reason: { ...text, description: 'Trace the guard and observed result. State what was disproved or what remains unproven.' } }),
  verdict: { ...text, enum: Object.keys(outcomes) },
  confidence: { ...text, enum: ['C0', 'C1', 'C2', 'C3'],
    description: 'C3 requires independent source proof and a failed refutation. A material gap caps confidence at C2.' },
  severity: { ...text, enum: ['P0', 'P1', 'P2', 'P3', 'P4'],
    description: 'First supported level in verify.md. Later recovery does not prevent a broken core guarantee.' },
  sensitive,
}));

console.log(`reviewer=--model ${model} --effort ${effort}`);
console.log(`investigation=${JSON.stringify(object({ ...envelope, findings }))}`);
console.log(`verification=${JSON.stringify(object({ ...envelope, verdicts }))}`);
