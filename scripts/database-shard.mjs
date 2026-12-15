import { relative } from "node:path";

// Assign longest files first. All runners must resolve both file and load ties
// identically, without relying on locale, discovery order or local Vitest caches.
/**
 * @template {{ moduleId: string }} T
 * @param {readonly T[]} files
 * @param {string} root
 * @param {{ index: number, count: number }} shard
 * @param {{ filesMs: Record<string, number>, medianMs: number }} times
 * @returns {T[]}
 */
export function databaseShard(files, root, { index, count }, { filesMs, medianMs }) {
  const ranked = files.map(file => {
    const key = relative(root, file.moduleId).replaceAll("\\", "/");
    return { file, key, ms: filesMs[key] ?? medianMs };
  });
  ranked.sort((a, b) => {
    if (a.ms !== b.ms) return b.ms - a.ms;
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });

  const loads = Array(count).fill(0);
  const selected = [];
  for (const { file, ms } of ranked) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += ms;
    if (lightest === index - 1) selected.push(file);
  }
  return selected;
}
