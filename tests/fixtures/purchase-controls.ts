import { vi } from "vitest";
import type { NewPoControls } from "@/components/mgr/views/new-po";
import type { ReceivePoControls } from "@/components/mgr/views/receive-po";

export function draftControls(): NewPoControls {
  return {
    vendor: vi.fn(), expected: vi.fn(), material: vi.fn(), quantity: vi.fn(),
    cost: vi.fn(), lot: vi.fn(), add: vi.fn(), remove: vi.fn(), saveAndSend: vi.fn(),
  };
}

export function receiptControls(): ReceivePoControls {
  return {
    quantity: vi.fn(), lot: vi.fn(), cost: vi.fn(), bestBy: vi.fn(), cropYear: vi.fn(),
    location: vi.fn(), reason: vi.fn(), closureReason: vi.fn(), bin: vi.fn(), receivedOn: vi.fn(), sentVia: vi.fn(),
  };
}
