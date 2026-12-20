// Cancellation happens before pickup. Only a collected shipment can be delivered.
export type Shipment = { state: "queued" | "cancelled" | "collected" | "delivered" };

export function dispatched(shipment: Shipment) {
  return shipment.state === "collected" || shipment.state === "delivered";
}
