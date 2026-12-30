// components/mgr/views/me.tsx — shared staff Me drawing inside MeSheet: who
// you are, your brewery, and your own settings, Chat and gravity unit (#1513).
import { Fragment, type ReactNode } from "react";
import { BotIcon } from "@hugeicons/core-free-icons";
import { E } from "@/components/mgr/e";
import { SlackMark } from "@/components/mgr/brand-icons";
import { SubmitButton } from "@/components/mgr/submit-button";
import { GravityUnitControls } from "@/components/mgr/views/units";
import { ThemeToggle } from "@/components/mgr/theme-toggle";
import { navAbout } from "@/lib/mgr/nav";
import type { MeViewModel } from "@/lib/mgr/me-view";

export function MeView({ model, footer, switchAction, chatHref, agentsHref, hideAgents = false, units }: {
  model: MeViewModel;
  footer?: ReactNode;
  switchAction?: (formData: FormData) => void | Promise<void>;
  /** Chat settings destination. */
  chatHref?: string;
  /** Agent settings destination. */
  agentsHref?: string;
  hideAgents?: boolean;
  /** Live: GravityUnitForm part="mine", or null when its read failed. */
  units?: ReactNode;
}) {
  return (
    <>
      {model.name ? E.row(model.name, model.roles.join(", "), "", "", E.face({ name: model.name, className: "size-10" })) : null}
      {E.fld("Signed in as", model.email)}
      {E.ttl("Brewery")}
      {model.breweries.map((brewery) => <Fragment key={brewery.id ?? brewery.name}>{E.row(
        brewery.name,
        "",
        brewery.current ? "✓" : switchAction && brewery.id ? (
          <form action={switchAction}>
            <input type="hidden" name="breweryId" value={brewery.id} />
            <SubmitButton label="Switch" aria-label={`Switch to ${brewery.name}`} variant="ghost" size="sm" data-row-action data-tap
              className="bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary dark:bg-transparent dark:hover:bg-transparent" />
          </form>
        ) : E.act("Switch"),
        brewery.current ? "ok" : "",
      )}</Fragment>)}
      {E.nav("Chat", navAbout("Chat"), "", SlackMark, chatHref)}
      {!hideAgents && E.nav("Agents", navAbout("Agents"), "", BotIcon, agentsHref)}
      {units !== undefined ? units : model.units && <GravityUnitControls model={model.units} part="mine" />}
      <ThemeToggle />
      {E.sp()}
      {footer !== undefined ? footer : E.btns([["Guide", "g"], ["Change password", "g"], ["Sign out", "del"]])}
    </>
  );
}
