// lib/mgr/catalog-categories-view.ts — the duplicate-name check for adding a category.
// A rename is checked by the server.

/** Why `next` can't be added: a category has the same name in any letter case. */
export function categoryNameError(names: string[], next: string): string | undefined {
  const key = next.trim().toLowerCase();
  const duplicate = names.find(name => name.toLowerCase() === key);
  return duplicate ? `A category named ${duplicate} already exists` : undefined;
}
