import { reviseReading, type Inspection } from "./inspection";

// The toolbar shows each returned action. The editor supplies a validated reading to run().
export function inspectionActions(record: Inspection) {
  if (record.state !== "open") return [];
  return [{ label: "Revise reading", run: (value: number) => reviseReading(record, value) }];
}
