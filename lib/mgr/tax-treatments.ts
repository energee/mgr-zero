// Sale channel defaults and customer overrides share these values across
// command validation, forms and views.

export const TAX_TREATMENTS = ["taxable", "export", "vessel_supplies", "research", "transfer_in_bond"] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];
