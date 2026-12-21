import { operatingDayStart, type Reading } from "./shift-log";

// The export service takes inclusive millisecond bounds. Day is a validated YYYY-MM-DD.
export function exportShift(log: Reading[], day: string) {
  const first = operatingDayStart(day);
  const last = first + 86_400_000 - 1;
  return log.filter(r => r.recordedAt.getTime() >= first && r.recordedAt.getTime() <= last);
}
