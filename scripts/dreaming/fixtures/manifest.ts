import { netGrams, type Weighing } from "./weighing";

// Driver and receiving clerk read the same net contents from the same scale ticket.
export function driverManifest(ticket: Weighing) {
  return { netKg: (ticket.grossGrams - ticket.tareKg) / 1000 };
}

export function receivingLog(ticket: Weighing) {
  return { netGrams: netGrams(ticket) };
}
