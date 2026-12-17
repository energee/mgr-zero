import { readFileSync, writeFileSync } from 'node:fs';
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
let evidence = array(object({ path: text, line: integer, quote: text }));
let head = text;
let path = text;
if (indexed) {
  const plan = JSON.parse(readFileSync('plan.json', 'utf8'));
  head = { ...text, enum: [plan.head] };
  path = { ...text, enum: plan.targets };
  const index = citations(plan);
  writeFileSync('citations.jsonl', [...index].map(([id, entry]) => JSON.stringify({ id, ...entry })).join('\n') + '\n');
  // Keep the line catalog out of the schema; the verifier has two evidence
  // fields and duplicating hundreds of opaque IDs crowds out the actual task.
  evidence = array({ ...text, description: 'Exact id from citations.jsonl' });
  console.log('citation_prompt=For this sample, read citations.jsonl. Override the Markdown response format only: every evidence array must contain the exact id strings for your selected source lines, not objects. Use only tracked sample paths in inspected and paths, never citations.jsonl. In verification, give the verdict once and omit refutation.outcome. Keep the attempted refutation, reasoning and independent line evidence.');
}
const envelope = { version: { type: 'integer', enum: [1] }, head, inspected: array(path) };
const findings = array(object({
  rule: text, concept: text, paths: array(path), title: text, impact: text, expected: text,
  evidence, fix: text, risk: text, acceptance: text, sensitive,
}));
const verdicts = array(object({
  finding: integer, verdict: { ...text, enum: Object.keys(outcomes) },
  severity: { ...text, enum: ['P0', 'P1', 'P2', 'P3', 'P4'] },
  confidence: { ...text, enum: ['C0', 'C1', 'C2', 'C3'] }, sensitive, evidence,
  refutation: object({ attempt: text, ...(indexed ? {} : { outcome: { ...text, enum: Object.values(outcomes) } }), reason: text, evidence }),
}));

console.log(`investigation=${JSON.stringify(object({ ...envelope, findings }))}`);
console.log(`verification=${JSON.stringify(object({ ...envelope, verdicts }))}`);
