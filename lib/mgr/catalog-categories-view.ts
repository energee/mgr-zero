// lib/mgr/catalog-categories-view.ts — the duplicate-name check Manage categories shows before saving.

/** Why `next` can't be saved: another category (not `previous`) has the same name in any letter case. */
export function categoryNameError(names: string[], next: string, previous?: string): string | undefined {
  const key = next.trim().toLowerCase();
  const duplicate = names.find(name => name !== previous && name.toLowerCase() === key);
  return duplicate ? `A category named ${duplicate} already exists` : undefined;
}
