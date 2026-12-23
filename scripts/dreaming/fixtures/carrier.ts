// The carrier assigns its own route tickets under its external protocol, independently of warehouse returns.
// Its RT prefix means route ticket; the six characters after the dash can include letters.
export function validRouteTicket(value: string) {
  return value.length === 9 && /^RT-[A-Z0-9]{6}$/.test(value);
}

export function carrierManifest(tickets: string[]) {
  return tickets.filter(validRouteTicket);
}
