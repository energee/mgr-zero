// lib/mgr/api-schema.ts — reads a registered operation's Zod input schema well
// enough to document it: the field table and the example request body on every
// /docs/api page come from here, so an operation's docs cannot describe input
// its handler does not accept. Use Zod's core discriminated schema definitions.
import { core } from "zod";
import type { $ZodChecks, $ZodType, $ZodTypes } from "zod/v4/core";

// Zod documents this union cast for schema walkers; each definition is then
// narrowed by its type discriminator before accessing type-specific fields.
const definition = (node: $ZodType) => (node as $ZodTypes)._zod.def;

export type ApiField = { name: string; type: string; required: boolean };

/** The format a string or number check pins down: "uuid", "date", "safeint", … */
const formats = (node: $ZodType): string[] => {
  const own = node._zod.def;
  return [
    // z.uuid() carries its format itself; z.string().uuid() carries a check.
    ...("format" in own && typeof own.format === "string" ? [own.format] : []),
    ...(own.checks ?? []).map(c => {
      const def = c._zod.def;
      return "format" in def && typeof def.format === "string" ? def.format : def.check;
    }),
  ];
};

// Wrappers that change how a field may be omitted or emptied but not its shape.
// They nest — `z.object({…}).nullable().optional()` is optional→nullable→object,
// and `z.number().int().default(50)` is default→number — so both the label and
// the required flag have to walk the whole chain. Stopping at one level printed
// the wrapper's own name as the type ("default", "nullable") in the field table.
/** The schema node under every wrapper: the type a caller actually sends. */
const unwrapOptional = (node: $ZodType): $ZodType => {
  const def = definition(node);
  switch (def.type) {
    case "optional": case "nullable": case "default": case "prefault": case "readonly": case "catch":
      return unwrapOptional(def.innerType);
    default: return node;
  }
};

/** True when the field may be left out or supplies its own value. */
export const isOptional = (node: $ZodType) => core.safeParse(node, undefined).success;

/** True when `null` is an accepted value, at any depth of the wrapper chain. */
export const isNullable = (node: $ZodType) => core.safeParse(node, null).success;

/** A human type label for one schema node, e.g. `uuid`, `integer`, `keg or can`.
 * Members join with " or ", not "|" — the label lands inside a Markdown table
 * cell, where a bare pipe would break the row. A nullable field says so: `null`
 * can be the documented way to use it (set_brewery_quiet_hours clears its
 * quiet hours that way), and unwrapping `nullable` silently left the table
 * reading `string` / Required `yes`, with nothing to suggest otherwise. */
export function typeLabel(node: $ZodType): string {
  return isNullable(node) ? `${baseLabel(node)} or null` : baseLabel(node);
}

function baseLabel(node: $ZodType): string {
  const inner = unwrapOptional(node);
  const format = formats(inner);
  const def = definition(inner);
  switch (def.type) {
    case "string":
      if (format.includes("uuid")) return "uuid";
      if (format.includes("date")) return "date (YYYY-MM-DD)";
      if (format.includes("datetime")) return "timestamp (ISO 8601)";
      if (format.includes("email")) return "email";
      if (format.includes("length_equals")) return "string, fixed length";
      return "string";
    case "number":
      return format.includes("safeint") || format.includes("int") ? "integer" : "number";
    case "boolean": return "boolean";
    case "literal": return def.values.map(String).join(" or ");
    case "union": return def.options.map(typeLabel).join(" or ");
    case "enum": return Object.keys(def.entries ?? {}).join(" or ");
    case "array": return `array of ${typeLabel(def.element)}`;
    case "object": return "object";
    case "record": return `record of ${typeLabel(def.valueType)}`;
    default: return def.type ?? "unknown";
  }
}

// A guess is only useful if the field's own validator accepts it — sniffing a
// fixed set of named formats (uuid, date, …) silently fell back to the
// literal "string" for anything else, so a schema with an email, a state-code
// regex, an HH:MM check or a numeric string documented an example its own
// handler rejected (2026-09-06 review). These are tried in order and the
// first one the node's own `safeParse` accepts wins; none has to be "the"
// answer for every field, only for whichever this one turns out to be. The
// plain word goes first: an unconstrained field (`z.string().min(1)`) would
// otherwise show whichever format-looking candidate happens to satisfy it
// too — a UUID in a field that takes any string is a false hint about its
// shape. Only a field that actually rejects "string" falls through to a
// format that might fit it.
const STRING_CANDIDATES = [
  "string", "00000000-0000-0000-0000-000000000000", "2026-01-31", "CA",
  "user@example.com", "openai/gpt-5.4", "12:00", "2026-01-31T12:00:00Z", "1", "1.0",
  "19107", "012345678905", "(503) 555-0142", "C0123456789",
  "25318001000034", "https://ttbonline.gov/colasonline/publicViewAttachment.do?filename=Array.jpg&filetype=l",
];
const NUMBER_CANDIDATES = [1, 1.5, 0];

/** A placeholder value of the right shape, for the example request body. */
export function sampleValue(node: $ZodType): unknown {
  const inner = unwrapOptional(node);
  const def = definition(inner);
  switch (def.type) {
    case "string": {
      const fit = STRING_CANDIDATES.find((c) => core.safeParse(inner, c).success);
      if (fit === undefined) throw new Error(`api-schema: no sample string satisfies this field's checks (${JSON.stringify(formats(inner))})`);
      return fit;
    }
    case "number": {
      // Numeric bounds live in the check definitions, not the internal metadata
      // bag. Try their endpoints too (e.g. a reading's 25–212 °F); the validator
      // still decides whether an endpoint satisfies every check, including >/<.
      const bounds = (def.checks ?? []).flatMap(check => {
        const checkDef = (check as $ZodChecks)._zod.def;
        return (checkDef.check === "greater_than" || checkDef.check === "less_than") && typeof checkDef.value === "number"
          ? [checkDef.value] : [];
      });
      const fit = [...NUMBER_CANDIDATES, ...bounds].find(c => core.safeParse(inner, c).success);
      if (fit === undefined) throw new Error("api-schema: no sample number satisfies this field's checks");
      return fit;
    }
    case "boolean": return true;
    case "literal": return def.values[0];
    case "union": return sampleValue(def.options[0]);
    case "enum": return Object.keys(def.entries ?? {})[0];
    case "array": return [sampleValue(def.element)];
    case "object": return sampleInput(inner);
    case "record": {
      const key = core.safeParse(def.keyType, "field").success ? "field" : String(sampleValue(def.keyType));
      return { [key]: sampleValue(def.valueType) };
    }
    // An unhandled node type would otherwise become `null` in the example —
    // valid-looking JSON that fails the field's own schema. Fail at
    // generation time instead, where it is a one-line stack trace, not a
    // shipped example nobody re-validates.
    default: throw new Error(`api-schema: sampleValue has no case for zod type "${def.type}"`);
  }
}

/** Top-level fields of an operation's input, required ones first. */
export function fieldsOf(schema: $ZodType): ApiField[] {
  const def = definition(schema);
  const options = def.type === "union" ? def.options : undefined;
  if (options) {
    const fields = options.map(fieldsOf);
    return [...new Map(fields.flat().map(field => [field.name, { ...field,
      required: fields.every(option => option.some(f => f.name === field.name && f.required)),
    }])).values()];
  }
  const shape = def.type === "object" ? def.shape : undefined;
  if (!shape) return [];
  return Object.entries(shape)
    .map(([name, node]) => ({ name, type: typeLabel(node), required: !isOptional(node) }))
    .sort((a, b) => (a.required === b.required ? 0 : a.required ? -1 : 1));
}

export type LeafField = {
  name: string; description?: string; path: string[];
  date?: { kind: "date" | "datetime"; schema: $ZodType };
};

/** Every value an operation's input takes, at any depth, with what its schema says it means.
 * `path` is the keys that reach it; a `*` step stands for each item of an array. */
export function leafFields(node: $ZodType, name = "", inherited?: string, path: string[] = []): LeafField[] {
  const def = definition(node);
  const description = inherited ?? core.globalRegistry.get(node)?.description;
  switch (def.type) {
    case "string": {
      // z.iso.datetime carries its own format; z.string().date() carries a check.
      const format = "format" in def ? def.format : formats(node).find(f => f === "date" || f === "datetime");
      if (format === "date" || format === "datetime") return [{ name, description, path, date: { kind: format, schema: node } }];
      break;
    }
    case "object":
      return Object.entries(def.shape).flatMap(([key, field]) => leafFields(field, key, undefined, [...path, key]));
    case "array":
      return leafFields(def.element, name, description, [...path, "*"]);
    case "optional": case "nullable": case "nonoptional": case "default": case "prefault": case "readonly": case "catch":
      return leafFields(def.innerType, name, description, path);
    case "pipe":
      return leafFields(def.in, name, description, path);
    case "union":
      // A union of objects is alternative shapes; a union of values is one field.
      if (def.options.some(option => definition(option).type === "object")) {
        return def.options.flatMap(option => leafFields(option, name, description, path));
      }
  }
  return [{ name, description, path }];
}

/** The values a real input holds at a leaf's `path`, each with where it sits, such as `lines[0].skuId`.
 * A value the input left out yields nothing. A null or an empty array is kept, because clearing a value says something. */
export function valuesAt(input: unknown, path: string[], at = ""): { at: string; value: unknown }[] {
  if (input === undefined) return [];
  if (input === null || path.length === 0) return [{ at, value: input }];
  const [step, ...rest] = path;
  if (step === "*") {
    return Array.isArray(input) && input.length > 0
      ? input.flatMap((item, index) => valuesAt(item, rest, `${at}[${index}]`))
      : [{ at, value: input }];
  }
  if (typeof input !== "object") return [];
  return valuesAt((input as Record<string, unknown>)[step], rest, at ? `${at}.${step}` : step);
}

/** An example input: required fields, plus one optional field when a cross-field rule requires it. */
export function sampleInput(schema: $ZodType): Record<string, unknown> {
  const def = definition(schema);
  const options = def.type === "union" ? def.options : undefined;
  if (options) return sampleInput(options[0]);
  const shape = def.type === "object" ? def.shape : undefined;
  if (!shape) return {};
  const sample: Record<string, unknown> = {};
  for (const [name, node] of Object.entries(shape)) {
    if (isOptional(node)) continue;
    sample[name] = sampleValue(node);
  }
  // Paired nullable fields can require clearing together (quiet hours' start/end).
  // Keep useful non-null examples whenever they already pass the full schema.
  if (!core.safeParse(schema, sample).success) {
    const cleared = { ...sample };
    for (const [name, node] of Object.entries(shape)) {
      if (!isOptional(node) && isNullable(node)) cleared[name] = null;
    }
    if (core.safeParse(schema, cleared).success) return cleared;
  }
  // A refine over optional fields (one of a set required) rejects the
  // required-only sample. Add optional fields in order until it parses: a
  // schema with two such refines (record_fermentation_reading: a tank or
  // batch, and a value) needs two.
  for (const [name, node] of Object.entries(shape)) {
    if (core.safeParse(schema, sample).success) break;
    if (isOptional(node)) sample[name] = sampleValue(node);
  }
  return sample;
}
