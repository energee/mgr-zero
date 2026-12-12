// components/mgr/views/recipes.tsx — Recipes list, one header for inventory
// and live: a back to More and New recipe. The recipes are drawn by the shared
// RecordTable (Recipe, Added; #1516), each header sorting the rows, each title opening its recipe. The title is
// the brand the recipe brews; under it sit the recipe's own name when it adds to that title, No brand yet for a
// recipe not linked to one, and Not written yet for a recipe whose sheet has not been saved. A
// Water profiles row follows the list under its own Water heading. Live
// passes the back, create and Water profiles hrefs in the model, and linkRows
// so each name links its recipe; inventory leaves them for the explorer to resolve.
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { RecordTable } from "@/components/mgr/views/record-table";
import type { RecipesViewModel } from "@/lib/mgr/recipes-view";
import { WATER_PROFILES_CAPTION } from "@/lib/mgr/water-profiles-view";

export function RecipesView({ model, controls, linkRows }: {
  model: RecipesViewModel;
  /** The search strip (components/mgr/list-controls.tsx). */
  controls?: ReactNode;
  /** Live: each name links its recipe. Inventory leaves names inert taps, as Customers does. */
  linkRows?: boolean;
}) {
  return (
    <>
      {E.back("More", "Recipes", E.btn("New recipe", "p", model.createHref), model.backHref)}
      {controls}
      {model.empty
        ? E.blank(model.empty)
        : <RecordTable
          headers={["Recipe", "Added"]}
          align={["l", "l"]}
          // The list arrives newest first; the Added arrow says so before any click.
          defaultSort={{ column: 1, desc: true }}
          rows={model.rows.map((row) => {
            // The lines under the title, joined by a dot: the description, No brand yet, and Not written yet in the warning style.
            const under: ReactNode[] = [];
            if (row.description) under.push(row.description);
            if (!row.branded) under.push("No brand yet");
            if (!row.written) under.push(<span className="text-warning-foreground">Not written yet</span>);
            return {
              key: row.key,
              href: linkRows ? row.href : undefined,
              to: "Recipe",
              note: under.length ? under.map((part, i) => <Fragment key={i}>{i > 0 ? " · " : null}{part}</Fragment>) : undefined,
              cells: [row.title, row.added],
            };
          })}
        />}
      {/* A heading, so the row reads as its own destination and not as a recipe named Water profiles. */}
      {E.ttl("Water")}
      {E.nav("Water profiles", WATER_PROFILES_CAPTION, "", undefined, model.waterProfilesHref)}
    </>
  );
}
