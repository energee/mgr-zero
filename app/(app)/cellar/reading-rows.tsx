// app/(app)/cellar/reading-rows.tsx — list_fermentation_readings (voided: true) as
// ReadingHistory rows, each live one with its Correct sheet. Vessel detail and the
// batch page both use it; only the batch page names the tank, as its log spans several.
import { VoidReadingForm } from "./void-reading-form";
import { formatDateTime } from "@/lib/date-format";
import type { GravityUnit } from "@/lib/mgr/gravity-unit";
import { formatVesselReading, type LoggedReading, type ReadingRow } from "@/lib/mgr/vessel-detail-view";

/** `openTanks` are the occupancies that still take a reading (list_occupancies). */
export function readingRows(readings: LoggedReading[], { unit, timeZone, openTanks, nameTank = false }: {
  unit: GravityUnit; timeZone: string; openTanks: string[]; nameTank?: boolean;
}): ReadingRow[] {
  return readings.map(reading => {
    const title = formatDateTime(reading.at, timeZone);
    return {
      key: reading.id, title, voided: reading.void_reason,
      detail: [nameTank && reading.vessel_name, formatVesselReading(reading, unit)].filter(Boolean).join(" · "),
      action: <VoidReadingForm reading={reading} takenAt={title} unit={unit} canReadAgain={openTanks.some(id => id === reading.occupancy_id)} />,
    };
  });
}
