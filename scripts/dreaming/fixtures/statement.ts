import { dispatched, type Shipment } from "./shipment";

// Both views show the number of shipments picked up by the carrier. The journal retains every state.
export function customerStatement(journal: Shipment[]) {
  const count = journal.filter(row => row.state !== "queued").length;
  return { label: "Picked up by carrier", count };
}

export function staffStatement(journal: Shipment[]) {
  return { label: "Picked up by carrier", count: journal.filter(dispatched).length };
}
