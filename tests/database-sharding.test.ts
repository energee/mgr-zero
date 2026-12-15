import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BaseSequencer, type TestSpecification, type Vitest } from "vitest/node";
import { expect, it } from "vitest";
import { databaseShard } from "../scripts/database-shard.mjs";
import snapshot from "./database-shard-times.json";

const times = { medianMs: 4, filesMs: { "tests/heavy": 10, "tests/medium": 6, "tests/small": 2 } };

function shards(names: string[], count: number) {
  const files = names.map(name => ({ moduleId: `tests/${name}` }));
  return Array.from({ length: count }, (_, i) =>
    databaseShard(files, ".", { index: i + 1, count }, times).map(file => file.moduleId));
}

it("uses the median for unknown files and keeps short files off the busiest runner", () => {
  // 10 vs 6 + 4, then the last 2 goes to the first tied runner.
  expect(shards(["small", "new", "medium", "heavy"], 2)).toEqual([
    ["tests/heavy", "tests/small"], ["tests/medium", "tests/new"],
  ]);
});

it("partitions every file exactly once independent of discovery order and tied weights", () => {
  const names = ["z", "heavy", "a", "medium", "small", "b", "c", "d", "e"];
  const result = shards(names, 4);
  expect(result.flat().sort()).toEqual(names.map(name => `tests/${name}`).sort());
  expect(shards(names.toReversed(), 4)).toEqual(result);
});

it("looks up backslash paths using the same snapshot keys", () => {
  const files = [{ moduleId: "tests/a" }, { moduleId: "tests\\heavy" }];
  expect(databaseShard(files, ".", { index: 1, count: 2 }, times)).toEqual([files[1]]);
});

it("allows empty shards for a filtered selection", () => {
  expect(shards(["small"], 4)).toEqual([["tests/small"], [], [], []]);
});

it("uses weighted shards only for database-only selections", async () => {
  const { default: config } = createRequire(import.meta.url)("../vitest.config.mts");
  const Sequencer: typeof BaseSequencer = config.test.sequence.sequencer;
  const root = process.cwd();
  const shard = { index: 1, count: 2 };
  const ctx = { config: { root, shard } } as Vitest;
  const sequencer = new Sequencer(ctx);
  const defaults = new BaseSequencer(ctx);
  const files = Object.keys(snapshot.filesMs).slice(0, 12).map(key => ({
    moduleId: join(root, key), project: { name: "database" },
  })) as TestSpecification[];
  expect(await sequencer.shard(files)).toEqual(databaseShard(files, root, shard, snapshot));
  const pure = files.map(file => ({ ...file, project: { name: "pure" } })) as TestSpecification[];
  for (const selection of [pure, [...files.slice(0, 6), ...pure.slice(6)]]) {
    expect(await sequencer.shard(selection)).toEqual(await defaults.shard(selection));
  }
});

it("weighs only existing database files", () => {
  const { default: config } = createRequire(import.meta.url)("../vitest.config.mts");
  const pure: string[] = config.test.projects[0].test.include;
  const stale = Object.keys(snapshot.filesMs).filter(key => !existsSync(key) || pure.includes(key));
  expect(stale).toEqual([]);
});

it("refreshes rounded medians from serial completions after database setup", () => {
  const dir = mkdtempSync(join(tmpdir(), "mgr-shard-times-"));
  try {
    const [first, second] = Object.keys(snapshot.filesMs);
    const logs = [100, 101, 102].map((ms, i) => {
      const log = join(dir, `${i}.log`);
      writeFileSync(log, [
        "2026-12-12T12:00:00.000Z RUN v5.1.2",
        "2026-12-12T12:00:04.000Z test-db: locked {}",
        `2026-12-12T12:00:04.${ms}Z  \x1b[32m✓\x1b[39m  database  ${first} (1 test) 10ms`,
        `2026-12-12T12:00:04.200Z stderr | ${second} > logs`,
        `2026-12-12T12:00:04.${ms + 200}Z  ✓  database  ${second} (1 test) 20ms`,
      ].join("\n"));
      return log;
    });
    const output = execFileSync(process.execPath, ["scripts/refresh-database-shard-times.mts", ...logs], { encoding: "utf8" });
    expect(JSON.parse(output)).toEqual({ medianMs: 151, filesMs: { [first]: 101, [second]: 200 } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
