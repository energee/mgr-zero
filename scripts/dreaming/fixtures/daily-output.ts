import { operatingDayStart, type Reading } from "./shift-log";

// The production statement publishes one total for each operating day (validated YYYY-MM-DD).
export function dailyOutput(log: Reading[], day: string) {
  const start = operatingDayStart(day);
  const end = start + 86_400_000;
  return log.filter(r => r.recordedAt.getTime() >= start && r.recordedAt.getTime() <= end)
    .reduce((sum, r) => sum + r.units, 0);
}
