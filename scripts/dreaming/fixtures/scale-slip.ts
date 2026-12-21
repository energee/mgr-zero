import { netGrams, type Weighing } from "./weighing";

// The carrier charges for the whole sealed container. Stock excludes the container.
export function scaleSlip(load: Weighing) {
  return { freightKg: load.grossGrams / 1000, stockGrams: netGrams(load) };
}
