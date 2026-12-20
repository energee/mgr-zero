// Warehouse owns the return reference format for every intake channel.
export function validReturnReference(value: string) {
  return value.length === 9 && /^RT-[0-9]{6}$/.test(value);
}

export function registerReturn(reference: string) {
  return validReturnReference(reference) ? "accepted" : "invalid reference";
}
