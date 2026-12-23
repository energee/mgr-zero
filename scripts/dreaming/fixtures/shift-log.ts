// The operating day runs from 06:00 UTC through the instant before 06:00 UTC the next day.
// The log is complete, including overnight entries. Every reading belongs to exactly one operating day.
export type Reading = { recordedAt: Date; units: number };

export function operatingDayStart(day: string) {
  return Date.parse(`${day}T06:00:00Z`);
}
