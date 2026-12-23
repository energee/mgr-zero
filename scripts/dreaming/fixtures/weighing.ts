// The scale emits whole grams. The sealed container's tare is stamped in whole kilograms.
// Measurements are validated on intake: 1–500 kg gross, 1–10 kg tare, gross exceeds tare.
export type Weighing = { grossGrams: number; tareKg: number };

export function netGrams(load: Weighing) {
  return load.grossGrams - load.tareKg * 1000;
}
