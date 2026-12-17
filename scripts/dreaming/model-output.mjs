// The action needs a JSON schema to require a result. gates.mjs still checks
// untrusted values, target coverage, references and exact quotes against Git.
const text = { type: 'string' };
const integer = { type: 'integer' };
const sensitive = { type: 'boolean' };
const array = items => ({ type: 'array', items });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const evidence = array(object({ path: text, line: integer, quote: text }));
const envelope = { version: { type: 'integer', enum: [1] }, head: text, inspected: array(text) };
const findings = array(object({
  rule: text, concept: text, paths: array(text), title: text, impact: text, expected: text,
  evidence, fix: text, risk: text, acceptance: text, sensitive,
}));
const verdicts = array(object({
  finding: integer, verdict: { ...text, enum: ['confirmed', 'refuted', 'uncertain'] },
  severity: { ...text, enum: ['P0', 'P1', 'P2', 'P3', 'P4'] },
  confidence: { ...text, enum: ['C0', 'C1', 'C2', 'C3'] }, sensitive, evidence,
  refutation: object({ attempt: text, outcome: { ...text, enum: ['survives', 'refuted', 'inconclusive'] }, reason: text, evidence }),
}));

console.log(`investigation=${JSON.stringify(object({ ...envelope, findings }))}`);
console.log(`verification=${JSON.stringify(object({ ...envelope, verdicts }))}`);
