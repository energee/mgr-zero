// tests/crop-year-cases.ts — the shared fixture for reading a crop year off a hop
// lot code. Both the SQL function private.crop_year_from_lot_code and its
// TypeScript twin cropYearFromLotCode are tested against these rows, so the two
// rules cannot drift apart. `year` is "" for a code that carries none.
export const CROP_YEAR_CASES: { code: string; year: string }[] = [
  { code: "NL26-M123-RWA", year: "2026" },
  { code: "NL25-15HK-NSN", year: "2025" },
  { code: "EH26-115T-ESXy", year: "2026" },
  { code: "MTE26-259-0520", year: "2026" }, // a three-letter prefix
  { code: "AUGA-1402", year: "" },
  { code: "CM-26-4288", year: "" }, // a malt lot, not a year
  { code: "L-0790", year: "" },
  { code: "nl26-M123-RWA", year: "" }, // small letters
  { code: "NL2026-M123", year: "" }, // four digits
  { code: "XNL26", year: "" }, // no dash after the year
  { code: "", year: "" },
];
