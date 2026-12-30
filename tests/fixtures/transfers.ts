import { LOC_WAREHOUSE, LOC_TAPROOM, SKU_HAZY, SKU_PILS } from "./demo";
import type { TransfersSnapshot } from "@/lib/mgr/transfers-view";
import type { NewTransferViewModel } from "@/lib/mgr/new-transfer-view";
import type { TransferDetailSnapshot } from "@/lib/mgr/transfer-detail-view";

const LOC_STORAGE = { id: "00000000-0000-4000-8000-000000000003", name: "Storage" };

const TRF_7 = "00000000-0000-4000-8000-0000000000t7";

const TRF_6 = "00000000-0000-4000-8000-0000000000t6";

export const transfersList: TransfersSnapshot = {
  timeZone: "America/New_York",
  transfers: [
    {
      id: TRF_7,
      transfer_no: 7,
      status: "submitted",
      created_at: "2026-12-25T02:00:00Z",
      received_at: null,
      from_name: LOC_WAREHOUSE.name,
      to_name: LOC_TAPROOM.name,
      line_count: 2,
    },
    {
      id: TRF_6,
      transfer_no: 6,
      status: "picked",
      created_at: "2026-12-24T02:00:00Z",
      received_at: null,
      from_name: LOC_WAREHOUSE.name,
      to_name: LOC_STORAGE.name,
      line_count: 1,
    },
  ],
};

export const newTransferDraft: NewTransferViewModel = {
  from: LOC_WAREHOUSE.name,
  fromOptions: [LOC_WAREHOUSE.name, LOC_TAPROOM.name, LOC_STORAGE.name],
  fromBin: "Walk-in",
  fromBinOptions: ["Walk-in", "Cold", "Dry"],
  to: LOC_TAPROOM.name,
  toOptions: [LOC_TAPROOM.name, LOC_STORAGE.name],
  toBin: "Cold",
  toBinOptions: ["Walk-in", "Cold", "Dry"],
  skuOptions: [SKU_HAZY, SKU_PILS].map(sku => ({ value: sku.name, label: sku.name })),
  lines: [
    { title: SKU_HAZY.name, qty: 2 },
    { title: SKU_PILS.name, qty: 4 },
  ],
};

export const transferDetailSubmitted: TransferDetailSnapshot = {
  timeZone: transfersList.timeZone,
  backHref: "#",
  transfer: {
    id: TRF_7,
    transfer_no: 7,
    status: "submitted",
    created_at: "2026-12-25T02:00:00Z",
    received_at: null,
    from_name: LOC_WAREHOUSE.name,
    to_name: LOC_TAPROOM.name,
  },
  lines: [
    { id: "l1", name: SKU_HAZY.name, from_bin: "Walk-in", to_bin: "Cold", qty: 2, unit: "units" },
    { id: "l2", name: SKU_PILS.name, from_bin: "Walk-in", to_bin: "Cold", qty: 4, unit: "units" },
  ],
  sources: [
    { id: "l1", qty: 2, requested: 2, step: 0.01, sources: [{ lotId: "lot-hazy", name: SKU_HAZY.name, lotCode: "L-0081", qty: 12 }] },
    { id: "l2", qty: 4, requested: 4, step: 0.01, sources: [
      { lotId: "lot-pils", name: SKU_PILS.name, lotCode: "L-0082", qty: 8 },
      { lotId: null, name: SKU_PILS.name, lotCode: null, qty: 2 },
    ] },
  ],
};
