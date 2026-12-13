// Run from the repo root with one raw GitHub Actions job log per successful shard.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
}

const listing = execFileSync(process.execPath, [
  "node_modules/vitest/vitest.mjs", "list", "--project", "database", "--filesOnly", "--json",
], { encoding: "utf8" });
const specs: { file: string }[] = JSON.parse(listing);
const current = specs.map(spec => relative(process.cwd(), spec.file).replaceAll("\\", "/")).sort();
const samples = new Map<string, number[]>();
for (const log of process.argv.slice(2)) {
  let previous: number | undefined;
  let measured = 0;
  for (const line of stripVTControlCharacters(readFileSync(log, "utf8")).split("\n")) {
    // Start after the lock and identity checks, not at Vitest's RUN banner.
    const match = /^(\S+Z)\s+(?:test-db: locked |✓\s+database\s+(tests\/.+?\.test\.ts)\s+\()/.exec(line);
    if (!match) continue;
    const [, timestamp, file] = match;
    const end = Date.parse(timestamp);
    if (file && previous === undefined) throw new Error(`Missing test-db: locked before ${file} in ${log}`);
    // Serial completion gaps include worker startup and imports, unlike Vitest's test-body times.
    if (file && previous !== undefined && end > previous) {
      const durations = samples.get(file) ?? [];
      durations.push(end - previous);
      samples.set(file, durations);
      measured++;
    }
    previous = end;
  }
  if (!measured) throw new Error(`No database timings in ${log}`);
}

const filesMs: Record<string, number> = {};
for (const file of current) {
  const durations = samples.get(file);
  if (durations) filesMs[file] = median(durations);
}
const weights = Object.values(filesMs);
if (!weights.length) throw new Error("Supply successful shard logs matching current database tests");
console.error(`Measured ${weights.length}/${current.length} database files`);
console.log(JSON.stringify({ medianMs: median(weights), filesMs }, null, 2));
