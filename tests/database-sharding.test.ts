import { expect, it } from "vitest";
import { databaseShard } from "../scripts/database-shard.mjs";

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
