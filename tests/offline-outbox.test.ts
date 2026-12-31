import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { command, CommandResponseError } from "@/lib/commands/client";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { OfflineOutboxView } from "@/components/mgr/views/composer";
import { FermentationReadingActionsView, FermentationReadingView } from "@/components/mgr/views/fermentation-reading";
import { dateTimeInput, dateTimeInputInstant } from "@/lib/date-format";
import { helpTexts } from "./help-texts";
import {
  createReadingAttempt,
  readingOutboxRow,
  discardOutbox,
  dismissOutboxQuarantine,
  flushOutbox,
  OUTBOX_ENTRY_PREFIX,
  OUTBOX_QUARANTINE_KEY,
  outboxQuarantineNotice,
  OUTBOX_RETIREMENT_MAX_AGE_MS,
  outboxDiscardConfirmation,
  readOutboxAttempt,
  readOutbox,
  sendOutboxAttempt,
  storeOutboxAttempt,
  visibleOutbox,
  type OfflineScope,
} from "@/lib/composer/outbox";

const ids = {
  actor: "11111111-1111-4111-8111-111111111111",
  brewery: "22222222-2222-4222-8222-222222222222",
  occupancy: "33333333-3333-4333-8333-333333333333",
  request: "44444444-4444-4444-8444-444444444444",
};
const scope: OfflineScope = { actorId: ids.actor, breweryId: ids.brewery, roles: ["brewer"] };
const input = { occupancyId: ids.occupancy, at: "2026-09-10T14:15:16.000Z", tempF: 68, gravityPlato: 4.2, ph: 4.1, note: "steady" };

it("offers an exact retry or a reviewed new reading only when the saved state permits it", () => {
  const entry = createReadingAttempt(scope, input, "FV3", { requestId: ids.request });
  const fixHref = `/cellar/${ids.occupancy}/reading?fixReading=${ids.request}`;
  expect(readingOutboxRow({ ...entry, state: "uncertain" })).toMatchObject({ retryable: true, fixHref });
  expect(readingOutboxRow({ ...entry, state: "fix" })).toMatchObject({ retryable: false, fixHref });
  const denied = readingOutboxRow({ ...entry, state: "permission_changed" });
  expect(denied.retryable).toBe(false);
  expect(denied.fixHref).toBeUndefined();
  expect(readingOutboxRow({ ...entry, input: { ...input, occupancyId: undefined, batchId: ids.request } }).fixHref).toBeUndefined();
  for (const state of ["queued", "uncertain", "fix", "permission_changed"] as const) {
    const demoted = readingOutboxRow({ ...entry, state }, ["sales"]);
    expect(demoted.retryable).toBe(false);
    expect(demoted.fixHref).toBeUndefined();
    expect(demoted.status).toBe("Your current roles cannot send this reading.");
  }
});
class MemoryStorage implements Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> {
  values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

class TabStorage implements Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> {
  private snapshot: Map<string, string>;
  constructor(private backing: Map<string, string>) { this.snapshot = new Map(backing); }
  get length() { return this.snapshot.size; }
  key(index: number) { return [...this.snapshot.keys()][index] ?? null; }
  getItem(key: string) {
    // Entries model a tab's stale captured state; retirement markers are the
    // storage-owner guard that every mutation must consult before writing.
    return (key.startsWith("mgr-offline-outbox:v2-retired:") ? this.backing : this.snapshot).get(key) ?? null;
  }
  setItem(key: string, value: string) { this.snapshot.set(key, value); this.backing.set(key, value); }
  removeItem(key: string) { this.snapshot.delete(key); this.backing.delete(key); }
}

function attempt(requestId = ids.request, currentScope = scope) {
  return createReadingAttempt(currentScope, input, "Record fermentation reading · FV3", {
    requestId, capturedAt: "2026-09-10T14:15:17.000Z",
  });
}

describe("action-specific offline outbox", () => {
  it("preserves offset and fractional-second instants through brewery-time recovery (#1379)", () => {
    const storage = new MemoryStorage();
    const historical = { ...input, at: "2026-11-01T01:30:00.987-05:00" };
    const original = createReadingAttempt(scope, historical, "FV3 historical observation");
    storeOutboxAttempt(storage, original);
    const recovered = readOutboxAttempt(storage, original.id)!;
    const wall = dateTimeInput(recovered.input.at, "America/New_York");
    expect(wall).toBe("2026-11-01T01:30:00");
    const reviewed = createReadingAttempt(scope, {
      ...recovered.input,
      at: dateTimeInputInstant(wall, "America/New_York", recovered.input.at),
    }, "FV3 reviewed observation");
    storeOutboxAttempt(storage, reviewed);
    expect(readOutboxAttempt(storage, original.id)?.input).toEqual(historical);
    expect(readOutboxAttempt(storage, reviewed.id)?.input).toEqual(historical);
    expect(reviewed.requestId).not.toBe(original.requestId);
    // A later brewery-zone display does not reinterpret either stored ISO payload.
    expect(dateTimeInput(recovered.input.at, "America/Los_Angeles")).toBe("2026-10-31T23:30:00");
    expect(readOutbox(storage).map(entry => entry.input.at)).toEqual([historical.at, historical.at]);
  });

  it("freezes and persists the exact eligible reading before transport", async () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storeOutboxAttempt(storage, frozen);
    const send = vi.fn(async () => ({ id: "reading" }));

    await expect(sendOutboxAttempt(storage, frozen.id, scope, send)).resolves.toMatchObject({ status: "sent" });
    expect(send).toHaveBeenCalledWith(ids.brewery, "record_fermentation_reading", input, ids.request, {
      actorId: ids.actor, breweryId: ids.brewery,
    });
    expect(readOutbox(storage)).toEqual([]);
    expect(JSON.stringify(frozen)).not.toMatch(/bearer|credential|password|access.?token/i);
    expect(getCommandDefinition("record_fermentation_reading")).toMatchObject({ idempotency: "dedupe", offlineReplay: true });
    for (const name of ["record_pick", "record_movement", "record_stock_transfer_pick", "receive_stock_transfer"]) {
      expect(getCommandDefinition(name)?.offlineReplay, name).not.toBe(true);
    }
  });

  it("keeps an offline reading eligible while any held role permits it", async () => {
    const storage = new MemoryStorage();
    const held: OfflineScope = { ...scope, roles: ["sales", "brewer"] };
    const frozen = attempt(ids.request, held);
    storeOutboxAttempt(storage, frozen);
    const send = vi.fn(async () => ({ id: "reading" }));
    await expect(sendOutboxAttempt(storage, frozen.id, held, send)).resolves.toMatchObject({ status: "sent" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(readOutbox(storage)).toEqual([]);
  });

  it.each(["row", "legacy-array"])("migrates a scalar-role %s without changing an uncertain request", async format => {
    const storage = new MemoryStorage();
    const expected = { ...attempt(), state: "uncertain" as const, attempts: 2, hadUncertainOutcome: true, lastError: "Response lost" };
    const previous = { ...expected, scope: { actorId: scope.actorId, breweryId: scope.breweryId, role: "brewer" } };
    const key = `${OUTBOX_ENTRY_PREFIX}${ids.request}`;
    storage.setItem(format === "row" ? key : "mgr-offline-outbox:v1", JSON.stringify(format === "row" ? previous : [previous]));
    expect(readOutbox(storage)).toEqual([expected]);
    expect(JSON.parse(storage.getItem(key)!)).toEqual(expected);
    expect(readOutboxAttempt(storage, ids.request)).toEqual(expected);
    const send = vi.fn(async () => ({ id: "reading" }));
    await expect(sendOutboxAttempt(storage, ids.request, { ...scope, roles: ["sales", "brewer"] }, send))
      .resolves.toMatchObject({ status: "sent" });
    expect(send).toHaveBeenCalledWith(ids.brewery, expected.name, expected.input, ids.request, {
      actorId: ids.actor, breweryId: ids.brewery,
    });
    expect(readOutbox(storage)).toEqual([]);
  });

  it("retains and surfaces a scalar-role reading if its storage migration cannot be saved", () => {
    const storage = new MemoryStorage();
    const key = `${OUTBOX_ENTRY_PREFIX}${ids.request}`;
    const raw = JSON.stringify({ ...attempt(), scope: { actorId: scope.actorId, breweryId: scope.breweryId, role: "brewer" } });
    storage.setItem(key, raw);
    storage.setItem = () => { throw new Error("quota"); };
    expect(() => readOutbox(storage)).toThrow(/save.*outbox/i);
    expect(storage.getItem(key)).toBe(raw);
  });

  it("does not send when durable storage fails", async () => {
    const storage = new MemoryStorage();
    storage.setItem = () => { throw new Error("quota"); };
    const send = vi.fn();
    expect(() => storeOutboxAttempt(storage, attempt())).toThrow(/save.*outbox/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("validates reloads, rejects unsupported commands, and sets unreadable legacy JSON aside (#463)", () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storeOutboxAttempt(storage, frozen);
    expect(readOutbox(storage)).toEqual([frozen]);
    expect(() => storeOutboxAttempt(storage, { ...frozen, name: "record_movement" } as unknown as typeof frozen)).toThrow(/not eligible/i);
    storage.values.set("mgr-offline-outbox:v1", "{broken");
    expect(readOutbox(storage)).toEqual([frozen]);
    expect(storage.getItem("mgr-offline-outbox:v1")).toBeNull();
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual(["{broken"]);
  });

  it("keeps valid legacy entries and quarantines a malformed sibling instead of throwing (#463)", () => {
    const storage = new MemoryStorage();
    const valid = attempt();
    const malformed = { ...attempt("55555555-5555-4555-8555-555555555555"), state: "bogus" };
    storage.values.set("mgr-offline-outbox:v1", JSON.stringify([valid, malformed]));

    expect(() => readOutbox(storage)).not.toThrow();
    expect(readOutbox(storage)).toEqual([valid]);
    expect(storage.getItem("mgr-offline-outbox:v1")).toBeNull();
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual([JSON.stringify(malformed)]);
    expect(outboxQuarantineNotice(storage)).toMatch(/1 unreadable offline reading was set aside and not sent/i);
    dismissOutboxQuarantine(storage);
    expect(outboxQuarantineNotice(storage)).toBeNull();
  });

  it("quarantines a legacy entry whose request identity conflicts with a stored row (#463)", () => {
    const storage = new MemoryStorage();
    const stored = attempt();
    storeOutboxAttempt(storage, stored);
    const conflicting = { ...stored, label: "Different reading" };
    storage.values.set("mgr-offline-outbox:v1", JSON.stringify([conflicting]));

    expect(readOutbox(storage)).toEqual([stored]);
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual([JSON.stringify(conflicting)]);
  });

  it("does not lose distinct readings saved from stale independent tab snapshots", () => {
    const backing = new Map<string, string>();
    const tabA = new TabStorage(backing);
    const tabB = new TabStorage(backing);
    const first = attempt();
    const second = attempt("77777777-7777-4777-8777-777777777777");

    storeOutboxAttempt(tabA, first);
    storeOutboxAttempt(tabB, second);

    const reloaded = new TabStorage(backing);
    expect(readOutbox(reloaded).map((entry) => entry.id).sort()).toEqual([first.id, second.id].sort());
  });

  it.each(["discarded", "sent"] as const)("does not resurrect an entry %s by another tab after a stale send fails", async (retiredBy) => {
    const backing = new Map<string, string>();
    const bootstrap = new TabStorage(backing);
    const frozen = attempt();
    storeOutboxAttempt(bootstrap, frozen);
    const tabA = new TabStorage(backing);
    const tabB = new TabStorage(backing);
    let rejectLate!: (error: Error) => void;
    const late = sendOutboxAttempt(tabA, frozen.id, scope, () => new Promise((_, reject) => { rejectLate = reject; }));

    if (retiredBy === "discarded") {
      discardOutbox(tabB, scope, [frozen.id], outboxDiscardConfirmation([frozen]));
    } else {
      await sendOutboxAttempt(tabB, frozen.id, scope, async () => ({}));
    }
    rejectLate(new TypeError("late offline result"));
    await late;

    expect(readOutbox(new TabStorage(backing))).toEqual([]);
  });

  it("timestamps and expires retirement markers to bound the storage keyspace", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-10T15:00:00.000Z"));
    try {
      const storage = new MemoryStorage();
      for (const requestId of [ids.request, "55555555-5555-4555-8555-555555555555", "77777777-7777-4777-8777-777777777777"]) {
        const frozen = attempt(requestId);
        storeOutboxAttempt(storage, frozen);
        await sendOutboxAttempt(storage, frozen.id, scope, async () => ({}));
      }
      const retired = () => [...storage.values.keys()].filter((key) => key.startsWith("mgr-offline-outbox:v2-retired:"));
      expect(retired()).toHaveLength(3);
      expect(JSON.parse(storage.getItem(retired()[0])!)).toEqual({ retiredAt: Date.now() });

      vi.setSystemTime(Date.now() + OUTBOX_RETIREMENT_MAX_AGE_MS - 1);
      readOutbox(storage);
      expect(retired()).toHaveLength(3);
      vi.setSystemTime(Date.now() + 2);
      readOutbox(storage);
      expect(retired()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resurrect a retired row when its marker expires during an older in-flight send", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-10T15:00:00.000Z"));
    try {
      const backing = new Map<string, string>();
      const bootstrap = new TabStorage(backing);
      const frozen = attempt();
      storeOutboxAttempt(bootstrap, frozen);
      const staleTab = new TabStorage(backing);
      const currentTab = new TabStorage(backing);
      let rejectLate!: (error: Error) => void;
      const late = sendOutboxAttempt(staleTab, frozen.id, scope, () => new Promise((_, reject) => { rejectLate = reject; }));
      await sendOutboxAttempt(currentTab, frozen.id, scope, async () => ({}));

      vi.setSystemTime(Date.now() + OUTBOX_RETIREMENT_MAX_AGE_MS + 1);
      readOutbox(new TabStorage(backing));
      expect([...backing.keys()].some((key) => key.startsWith("mgr-offline-outbox:v2-retired:"))).toBe(false);
      rejectLate(new TypeError("late offline result"));
      await late;
      expect(readOutbox(new TabStorage(backing))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains the exact uncertain row when retirement marker storage fails", async () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storeOutboxAttempt(storage, frozen);
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (key.startsWith("mgr-offline-outbox:v2-retired:")) throw new Error("quota");
      setItem(key, value);
    };

    await expect(sendOutboxAttempt(storage, frozen.id, scope, async () => ({}))).resolves.toMatchObject({ status: "uncertain" });
    expect(readOutbox(storage)[0]).toMatchObject({ id: frozen.id, requestId: frozen.requestId, input: frozen.input, state: "uncertain" });
  });

  it("migrates the shipped array and isolates one malformed per-entry row", () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storage.values.set("mgr-offline-outbox:v1", JSON.stringify([frozen]));
    expect(readOutbox(storage)).toEqual([frozen]);
    expect(storage.getItem("mgr-offline-outbox:v1")).toBeNull();
    expect([...storage.values.keys()].some((key) => key.startsWith("mgr-offline-outbox:v2:"))).toBe(true);

    storage.values.set("mgr-offline-outbox:v2:88888888-8888-4888-8888-888888888888", "{broken");
    expect(readOutbox(storage)).toEqual([frozen]);
    expect(outboxQuarantineNotice(storage)).toContain("1 unreadable offline reading was set aside and not sent");
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual(["{broken"]);
    expect(readOutbox(storage)).toEqual([frozen]);
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual(["{broken"]);
  });

  it("quarantines a mismatched row key without hiding its valid sibling", () => {
    const storage = new MemoryStorage();
    const original = attempt();
    storeOutboxAttempt(storage, original);
    const wrongKey = `${OUTBOX_ENTRY_PREFIX}55555555-5555-4555-8555-555555555555`;
    storage.setItem(wrongKey, JSON.stringify(original));
    expect(readOutbox(storage)).toEqual([original]);
    expect(storage.getItem(wrongKey)).toBeNull();
    expect(JSON.parse(storage.getItem(OUTBOX_QUARANTINE_KEY)!)).toEqual([JSON.stringify(original)]);
  });

  it("retains a malformed reading when it cannot durably set the row aside", () => {
    const storage = new MemoryStorage();
    const key = `${OUTBOX_ENTRY_PREFIX}${ids.request}`;
    storage.setItem(key, "{broken");
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (key === OUTBOX_QUARANTINE_KEY) throw new Error("quota");
      setItem(key, value);
    };
    expect(() => readOutbox(storage)).toThrow("saved requests were retained");
    expect(storage.getItem(key)).toBe("{broken");
  });

  it("does not replace immutable observation data for an existing request ID", () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storeOutboxAttempt(storage, frozen);
    expect(() => storeOutboxAttempt(storage, { ...frozen, input: { ...frozen.input, tempF: 72 } })).toThrow(/identity was already used/i);
    expect(readOutbox(storage)).toEqual([frozen]);
  });

  it("retains transient and uncertain attempts with the original ID and observation", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const network = vi.fn(async () => { throw new TypeError("offline"); });
    await expect(sendOutboxAttempt(storage, ids.request, scope, network)).resolves.toMatchObject({ status: "uncertain" });
    expect(readOutbox(storage)[0]).toMatchObject({ requestId: ids.request, input, state: "uncertain", hadUncertainOutcome: true, attempts: 1 });

    for (const status of [401, 408, 429, 503]) {
      const transient = vi.fn(async () => { throw new CommandResponseError(`status ${status}`, status); });
      await expect(sendOutboxAttempt(storage, ids.request, scope, transient)).resolves.toMatchObject({ status: "uncertain" });
      expect(readOutbox(storage)[0]).toMatchObject({ requestId: ids.request, input, state: "uncertain", hadUncertainOutcome: true });
    }

    const laterPermanent = vi.fn(async () => { throw new CommandResponseError("occupancy is closed", 400); });
    await expect(sendOutboxAttempt(storage, ids.request, scope, laterPermanent)).resolves.toMatchObject({ status: "uncertain" });
    expect(readOutbox(storage)[0]).toMatchObject({ requestId: ids.request, input, state: "uncertain", hadUncertainOutcome: true, attempts: 6 });
  });

  it.each([[429, "rate_limited"], [503, "admission_unavailable"]] as const)(
    "retries the exact saved reading after a first %i admission refusal",
    async (status, code) => {
      const storage = new MemoryStorage();
      storeOutboxAttempt(storage, attempt());
      const refused = async () => { throw new CommandResponseError("Try later", status, code); };

      await flushOutbox(storage, scope, refused);
      expect(readOutbox(storage)[0]).toMatchObject({ state: "queued", hadUncertainOutcome: false, lastError: "Try later" });

      const retry = vi.fn(async () => ({}));
      await flushOutbox(storage, scope, retry);
      expect(retry).toHaveBeenCalledWith(ids.brewery, "record_fermentation_reading", input, ids.request, {
        actorId: ids.actor, breweryId: ids.brewery,
      });
      expect(readOutbox(storage)).toEqual([]);
    },
  );

  it("keeps a lost response uncertain when a later retry is rate limited", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    await flushOutbox(storage, scope, async () => { throw new TypeError("offline"); });
    await flushOutbox(storage, scope, async () => { throw new CommandResponseError("Try later", 429, "rate_limited"); });
    expect(readOutbox(storage)[0]).toMatchObject({ state: "uncertain", hadUncertainOutcome: true });
  });

  it("marks a definitive first refusal Fix but never silently discards it", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const send = vi.fn(async () => { throw new CommandResponseError("occupancy is closed", 400); });
    await expect(sendOutboxAttempt(storage, ids.request, scope, send)).resolves.toMatchObject({ status: "fix" });
    expect(readOutbox(storage)[0]).toMatchObject({ requestId: ids.request, state: "fix", hadUncertainOutcome: false });
  });

  it("shows and flushes only the current identity and refuses a demoted role locally", async () => {
    const storage = new MemoryStorage();
    const other = attempt("55555555-5555-4555-8555-555555555555", { ...scope, actorId: "66666666-6666-4666-8666-666666666666" });
    storeOutboxAttempt(storage, attempt());
    storeOutboxAttempt(storage, other);
    expect(visibleOutbox(readOutbox(storage), scope).map((row) => row.id)).toEqual([ids.request]);

    const send = vi.fn(async () => ({}));
    await flushOutbox(storage, { ...scope, actorId: other.scope.actorId }, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown[])[3]).toBe(other.requestId);

    await expect(sendOutboxAttempt(storage, ids.request, { ...scope, roles: ["sales", "warehouse"] }, send)).resolves.toMatchObject({ status: "permission_changed" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(readOutbox(storage)[0]).toMatchObject({ id: ids.request, state: "permission_changed" });
  });

  it("replays the same uncertain reading after the original actor regains an eligible role", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    await sendOutboxAttempt(storage, ids.request, scope, async () => { throw new Error("response lost"); });
    const send = vi.fn(async () => ({}));
    await flushOutbox(storage, { ...scope, roles: ["sales"] }, send);
    const [denied] = readOutbox(storage);
    expect(denied).toMatchObject({ state: "permission_changed", hadUncertainOutcome: true });
    expect(readingOutboxRow(denied, ["admin"])).toMatchObject({ retryable: true, status: "Your permission is restored. Retry the exact saved reading." });
    await flushOutbox(storage, { ...scope, roles: ["admin"] }, send);
    expect(send).toHaveBeenCalledExactlyOnceWith(ids.brewery, denied.name, input, ids.request, { actorId: ids.actor, breweryId: ids.brewery });
    expect(readOutbox(storage)).toEqual([]);
  });

  it("preserves a first provider-declared uncertain 4xx instead of offering a corrected copy", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    await expect(sendOutboxAttempt(storage, ids.request, scope, async () => {
      throw new CommandResponseError("The provider may have saved it", 422, "provider_unconfirmed", undefined, true);
    })).resolves.toMatchObject({ status: "uncertain" });
    expect(readOutbox(storage)[0]).toMatchObject({ state: "uncertain", hadUncertainOutcome: true, requestId: ids.request });
  });

  it("leaves A's queue untouched for B and retries it when A returns", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const send = vi.fn(async () => ({}));
    const bScope = { ...scope, actorId: "66666666-6666-4666-8666-666666666666" };

    await flushOutbox(storage, bScope, send);
    expect(send).not.toHaveBeenCalled();
    expect(readOutbox(storage)).toHaveLength(1);

    await flushOutbox(storage, scope, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown[])[3]).toBe(ids.request);
    expect(readOutbox(storage)).toEqual([]);
  });

  it("retains a first context_changed refusal until actor A returns", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const changed = vi.fn(async () => { throw new CommandResponseError("context changed", 409, "context_changed"); });

    await expect(sendOutboxAttempt(storage, ids.request, scope, changed)).resolves.toMatchObject({ status: "uncertain" });
    expect(readOutbox(storage)[0]).toMatchObject({ id: ids.request, state: "uncertain", hadUncertainOutcome: true });

    const actorB = { ...scope, actorId: "66666666-6666-4666-8666-666666666666" };
    const success = vi.fn(async () => ({}));
    await flushOutbox(storage, actorB, success);
    expect(success).not.toHaveBeenCalled();
    await flushOutbox(storage, scope, success);
    expect(success).toHaveBeenCalledTimes(1);
    expect((success.mock.calls[0] as unknown[])[3]).toBe(ids.request);
    expect(readOutbox(storage)).toEqual([]);
  });

  it("preserves the command envelope error code used by recovery classification", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false,
      error: { code: "context_changed", message: "context changed" },
    }), { status: 409, headers: { "content-type": "application/json" } })));
    try {
      await expect(command(ids.brewery, "record_fermentation_reading", input, ids.request)).rejects.toMatchObject({
        status: 409,
        code: "context_changed",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses one local flusher while server idempotency remains authoritative", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    let finish!: () => void;
    const send = vi.fn(() => new Promise<object>((resolve) => { finish = () => resolve({}); }));
    const first = flushOutbox(storage, scope, send);
    const second = flushOutbox(storage, scope, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    finish();
    await Promise.all([first, second]);
    expect(readOutbox(storage)).toEqual([]);
  });

  it("reserves an exact send before synchronous storage notifications can start another", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const send = vi.fn(async () => ({ id: "reading" }));
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    let reentered: Promise<unknown> | undefined;
    target.addEventListener("mgr-outbox-change", () => {
      reentered ??= sendOutboxAttempt(storage, ids.request, scope, send);
    }, { once: true });
    try {
      await sendOutboxAttempt(storage, ids.request, scope, send);
      await reentered;
      expect(send).toHaveBeenCalledOnce();
      expect(readOutbox(storage)).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("sends on a browser that lacks Promise.withResolvers", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    // Safari before 17.4 and Chrome before 119 are supported and do not have it.
    const withResolvers = vi.spyOn(Promise, "withResolvers").mockImplementation(() => { throw new TypeError("Promise.withResolvers is not a function"); });
    try {
      await expect(sendOutboxAttempt(storage, ids.request, scope, async () => undefined)).resolves.toMatchObject({ status: "sent" });
    } finally { withResolvers.mockRestore(); }
  });

  it("does not share another account's in-flight outcome with a stale retry", async () => {
    const storage = new MemoryStorage();
    storeOutboxAttempt(storage, attempt());
    const { promise, resolve } = Promise.withResolvers<void>();
    const send = vi.fn(async () => { await promise; throw new Error("response lost"); });
    const sending = sendOutboxAttempt(storage, ids.request, scope, send);
    try {
      await expect(sendOutboxAttempt(storage, ids.request, { ...scope, actorId: "66666666-6666-4666-8666-666666666666" }, send))
        .resolves.toEqual({ status: "not_current" });
      await expect(sendOutboxAttempt(storage, ids.request, { ...scope, breweryId: "66666666-6666-4666-8666-666666666666" }, send))
        .resolves.toEqual({ status: "not_current" });
    } finally { resolve(); await sending; }
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not let an expired successful send retire a newly stored observation with the same identity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-10T15:00:00.000Z"));
    try {
      const backing = new Map<string, string>();
      const bootstrap = new TabStorage(backing);
      const frozen = attempt();
      storeOutboxAttempt(bootstrap, frozen);
      const staleTab = new TabStorage(backing);
      const currentTab = new TabStorage(backing);
      const { promise, resolve } = Promise.withResolvers<void>();
      const late = sendOutboxAttempt(staleTab, frozen.id, scope, async () => { await promise; return {}; });
      await sendOutboxAttempt(currentTab, frozen.id, scope, async () => ({}));
      vi.setSystemTime(Date.now() + OUTBOX_RETIREMENT_MAX_AGE_MS + 1);
      const newTab = new TabStorage(backing);
      readOutbox(newTab);
      const fresh = createReadingAttempt(scope, { ...input, tempF: 72 }, "Reviewed reading", { requestId: frozen.id });
      storeOutboxAttempt(newTab, fresh);
      resolve();
      await late;
      expect(readOutbox(new TabStorage(backing))).toEqual([fresh]);
    } finally { vi.useRealTimers(); }
  });

  it("lets a retained reading form observe exact-attempt retirement by the shell flusher", async () => {
    const storage = new MemoryStorage();
    const frozen = attempt();
    storeOutboxAttempt(storage, frozen);

    expect(readOutboxAttempt(storage, frozen.id)).toEqual(frozen);
    await flushOutbox(storage, scope, async () => ({ id: "saved-reading" }));
    expect(readOutboxAttempt(storage, frozen.id)).toBeNull();

    const form = readFileSync("app/(app)/cellar/[occupancyId]/reading/reading-form.tsx", "utf8");
    expect(form).toContain('addEventListener("mgr-outbox-change", reconcileAttempt)');
    expect(form).toContain('addEventListener("storage", onStorage)');
    expect(form).toMatch(/function reconcileAttempt[\s\S]{0,500}readOutboxAttempt\(localStorage, attempt!?\.id\)[\s\S]{0,500}router\.refresh\(\)/);
    // The page has no button that reopens the form, so a reading sent or discarded elsewhere leaves it as a save does.
    expect(form).toMatch(/function reconcileAttempt[\s\S]{0,500}goNext\.current && nextHref \? nextHref : returnHref[\s\S]{0,90}router\.refresh\(\)/);
  });

  it("refuses to discard an in-flight reading without partially discarding its siblings", async () => {
    const storage = new MemoryStorage();
    const first = attempt();
    const second = attempt("77777777-7777-4777-8777-777777777777");
    storeOutboxAttempt(storage, first);
    storeOutboxAttempt(storage, second);
    const { promise, resolve } = Promise.withResolvers<void>();
    const sending = sendOutboxAttempt(storage, first.id, scope, async () => { await promise; throw new Error("response lost"); });
    const pending = readOutbox(storage);
    try {
      expect(() => discardOutbox(storage, scope, [second.id, first.id], outboxDiscardConfirmation(pending))).toThrow("still being sent");
      expect(readOutbox(storage).map(row => row.id)).toEqual(pending.map(row => row.id));
    } finally { resolve(); await sending; }
    discardOutbox(storage, scope, [first.id], outboxDiscardConfirmation([first]));
    expect(readOutbox(storage).map(row => row.id)).toEqual([second.id]);
  });

  it("requires named discard confirmation and preserves siblings", () => {
    const storage = new MemoryStorage();
    const first = attempt();
    const second = attempt("77777777-7777-4777-8777-777777777777");
    storeOutboxAttempt(storage, first);
    storeOutboxAttempt(storage, second);
    const prompt = outboxDiscardConfirmation([first]);
    expect(prompt).toContain(first.label);
    expect(() => discardOutbox(storage, scope, [first.id], "Discard it")).toThrow(/confirmation/i);
    discardOutbox(storage, scope, [first.id], prompt);
    expect(readOutbox(storage).map((row) => row.id)).toEqual([second.id]);
  });

  it("shares the truthful reading-only outbox view and wires capture before send", () => {
    const view = createElement(OfflineOutboxView, { rows: [
      { id: "reading-fv3", label: "Record fermentation reading · FV3", status: "response not confirmed", retryable: true, fixHref: "/cellar/fv3/reading" },
      { id: "reading-fv2", label: "Record fermentation reading · FV2", status: "your role changed from brewer · this will not be sent" },
    ] });
    const markup = renderToStaticMarkup(view);
    expect(helpTexts(view)["Pending readings"]).toBe("Only fermentation readings can wait here. Movements, picks and transfers need a live connection.");
    expect(markup).toContain("Record fermentation reading · FV3");
    expect(markup).not.toMatch(/Record movement ·|Record pick ·|Record cellar transfer ·/);

    const form = readFileSync("app/(app)/cellar/[occupancyId]/reading/reading-form.tsx", "utf8");
    expect(form.indexOf("storeOutboxAttempt(localStorage, next)")).toBeLessThan(form.indexOf("await deliver(next)"));
    const values = { observedAt: "2026-09-10T08:10:00", tempF: "68", gravity: "4.2", ph: "4.1", note: "steady" };
    const editing = renderToStaticMarkup(createElement(FermentationReadingView, { formId: "reading", values, identity: { vessel: "FV3" }, unit: "plato", timeZone: "America/New_York" }));
    const recovery = renderToStaticMarkup(createElement(FermentationReadingActionsView, { formId: "reading", values, unit: "plato", recovery: { state: "uncertain", discardLabel: "FV3 reading" } }));
    expect(editing).toContain('type="datetime-local"');
    expect(renderToStaticMarkup(createElement(FermentationReadingActionsView, { formId: "reading", values, unit: "plato" }))).toContain("Save reading");
    expect(recovery).toContain("Retry exact reading");
    expect(recovery).toContain("Fix as new reading");
    expect(recovery).toContain("Discard FV3 reading");
  });
});
