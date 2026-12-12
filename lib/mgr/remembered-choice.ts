// lib/mgr/remembered-choice.ts — one choice a browser keeps between visits
// (the Work filter chip, the Water sheet's gallons or liters), read from
// localStorage after hydration so the server render never disagrees.
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
/** What was picked on this page load. It answers first, so a pick still shows when the browser refuses storage. */
const picked = new Map<string, string>();

/** The remembered choice under `key` and its setter. Anything stored that is not one of `choices` reads as `fallback`,
 *  which is also what the server renders. */
export function useRememberedChoice<T extends string>(key: string, choices: readonly T[], fallback: T): [T, (choice: T) => void] {
  const read = () => {
    let stored = picked.get(key);
    // No storage (private mode, a blocked cookie jar) leaves nothing remembered; the fallback is the honest answer.
    try { stored ??= localStorage.getItem(key) ?? undefined; } catch { /* no storage */ }
    return choices.includes(stored as T) ? (stored as T) : fallback;
  };
  const choice = useSyncExternalStore(subscribe, read, () => fallback);
  const pick = (next: T) => {
    picked.set(key, next);
    // The pick above still holds for this page load when storage refuses the write.
    try { localStorage.setItem(key, next); } catch { /* no storage */ }
    listeners.forEach((fn) => fn());
  };
  return [choice, pick];
}
