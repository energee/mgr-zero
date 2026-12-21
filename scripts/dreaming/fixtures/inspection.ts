// A filed inspection remains open until sign-off. Filing permanently freezes the readings.
export type Inspection = { state: "open" | "signed"; filed: boolean; reading: number };

export function reviseReading(record: Inspection, value: number) {
  if (record.filed || record.state !== "open") return "locked";
  record.reading = value;
  return "saved";
}
