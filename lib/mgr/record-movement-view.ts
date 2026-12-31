// lib/mgr/record-movement-view.ts — view-model for the shared Record movement sheet.
import type { MovementFieldErrors } from "@/lib/movement-form";

export type RecordMovementViewModel = {
  kind: string;
  kindOptions: string[];
  sku: string;
  /** The picked option's value (the live form's SKU id); sku is its label. */
  skuId?: string;
  /** SKU names are not unique, so the live form keys options by SKU id. */
  skuOptions: { value: string; label: string }[];
  /** Where SKUs are made, for a user who may make one (create_sku). null when
   *  this user may not, so the empty SKU note names who can; the inventory
   *  leaves it out and the link stays inert. */
  skusHref?: string | null;
  location: string;
  locationOptions: string[];
  bin: string;
  binOptions: string[];
  channel: string;
  channelOptions: string[];
  destState: string;
  destStateOptions: readonly string[];
  qty: string;
  /** Current stock in the selected SKU, bin and lot; absent until loaded. */
  onHand?: string;
  /** The typed fields' corrections (movementFieldErrors). A live form shows
   *  each once its field is left; a fixture shows it at once. */
  errors?: MovementFieldErrors;
  /** Absent until the form is complete: the submit's reason says what is missing. */
  preview?: string;
  direction?: string;
  directionOptions?: string[];
  lot?: string;
  lotId?: string;
  lotOptions?: { value: string; label: string }[];
  note?: string;
  /** An adjustment's Counted on day, and today, the last day it offers. */
  countedOn?: { day: string; today: string };
};
