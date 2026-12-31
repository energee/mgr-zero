// tests/help-texts.ts — reads what each ⓘ on a view says. Closed, an ⓘ keeps its text out of the
// markup, so the text comes from the E.help call that drew it.
import type { ReactNode } from "react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";
import { E } from "@/components/mgr/e";

/** Each ⓘ drawn in `node`, by what it is about: "Terms" for a field's, "this page" for a title's. */
export function helpTexts(node: ReactNode): Record<string, string> {
  const help = vi.spyOn(E, "help");
  const html = renderToStaticMarkup(createElement(Fragment, null, node));
  const drawn = help.mock.calls.map(([text, label = "About this page"]) => [label, String(text)]).filter(([label]) => html.includes(`aria-label="${label}"`));
  help.mockRestore();
  return Object.fromEntries(drawn.map(([label, text]) => [label!.replace("About ", ""), text]));
}
