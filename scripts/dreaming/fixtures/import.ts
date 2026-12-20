// The nightly import accepts the same warehouse return references as manual intake.
function validReference(value: string) {
  return value.length === 9 && /^RT-[0-9]{6}$/.test(value);
}

export function rejectedReferences(rows: string[]) {
  return rows.filter(reference => !validReference(reference));
}
