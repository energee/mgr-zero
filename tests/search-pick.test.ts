// SearchPick (components/mgr/search-pick.tsx) and E.searchPick: the searchable
// picker moved out of New Order's SKU field. Its open state is mocked closed so
// the element tree can be read without a renderer.
import { expect, it, vi } from "vitest";
import { defaultFilter } from "cmdk";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof ReactModule>(), useState: () => [false, () => {}], useId: () => "search-pick-test" }));
import { SearchPick } from "@/components/mgr/search-pick";
import { E } from "@/components/mgr/e";

const options = [{ value: "pale", label: "Pale malt" }, { value: "cascade", label: "Cascade" }];
const copy = { label: "Material", title: "Select material", placeholder: "Choose a material", searchPlaceholder: "Search materials", noMatchMessage: "No matching materials" };

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [node as ReactElement<Record<string, unknown>>, ...elements(node.props.children)];
}

it("shows the picked label, the placeholder when empty, and a retained value's label", () => {
  expect(renderToStaticMarkup(SearchPick({ ...copy, value: "pale", options }).props.trigger)).toContain("Pale malt");
  expect(renderToStaticMarkup(SearchPick({ ...copy, value: "", options }).props.trigger)).toContain("Choose a material");
  expect(renderToStaticMarkup(SearchPick({ ...copy, value: "gone", options, selectedLabel: "Old malt" }).props.trigger)).toContain("Old malt");
});

it("gives every option its label as a search keyword", () => {
  const items = elements(SearchPick({ ...copy, value: "", options }).props.children).filter(element => element.props.keywords);
  expect(items.map(item => [item.props.value, item.props.keywords])).toEqual([["pale", ["Pale malt"]], ["cascade", ["Cascade"]]]);
});

it("matches names rather than UUIDs while retaining distinct IDs for identical names", () => {
  const choices = [
    { value: "ace00000-0000-4000-8000-000000000000", label: "Willow Market" },
    { value: "11111111-1111-4111-8111-111111111111", label: "Ace Hotel" },
    { value: "22222222-2222-4222-8222-222222222222", label: "Ace Hotel" },
  ];
  const changed = vi.fn();
  const picker = SearchPick({ ...copy, value: "", options: choices, onChange: changed });
  const nodes = elements(picker.props.children);
  const command = nodes.find(element => element.props.label === copy.searchPlaceholder)!;
  const filter = (command.props.filter ?? defaultFilter) as typeof defaultFilter;
  expect(choices.filter(option => filter(option.value, "ace", [option.label]) > 0).map(option => option.label)).toEqual(["Ace Hotel", "Ace Hotel"]);
  const items = nodes.filter(element => element.props.keywords);
  (items[2].props.onSelect as () => void)();
  expect(changed).toHaveBeenCalledWith(choices[2].value);
});

it("does not say no matching while options are still pending", () => {
  const pending = SearchPick({ ...copy, value: "", options: [], optionsReady: false, feedback: createElement("p", null, "Loading materials") });
  expect(renderToStaticMarkup(pending.props.children)).not.toContain("No matching");
  const empty = SearchPick({ ...copy, value: "", options: [], emptyMessage: "No materials yet" });
  expect(renderToStaticMarkup(empty.props.children)).toContain("No materials yet");
});

it("E.searchPick labels the field and shows its placeholder", () => {
  const html = renderToStaticMarkup(E.searchPick("Material", "", options, { placeholder: "Choose a material" }));
  expect(html).toContain(">Material</label>");
  expect(html).toContain("Choose a material");
  expect(renderToStaticMarkup(E.searchPick("Material", "cascade", options))).toContain("Cascade");
});

it("makes the searchable filter visibly selectable like the adjacent select (#1255)", () => {
  const trigger = SearchPick({ ...copy, value: "pale", options, outlined: true }).props.trigger;
  expect(trigger.props.variant).toBe("outline");
  expect(renderToStaticMarkup(trigger)).toContain("<svg");
});

// orders-L46: a picked SKU drawn as a bare ghost button read as plain text. The chevron
// marks it as a picker without the border the owner rejects.
it("draws the chevron on the borderless trigger too", () => {
  const trigger = SearchPick({ ...copy, value: "pale", options }).props.trigger;
  expect(trigger.props.variant).toBe("ghost");
  expect(renderToStaticMarkup(trigger)).toContain("<svg");
});

// orders-L44: the search box had only a placeholder. cmdk names its input from Command's label.
it("names the search box with its placeholder", () => {
  const command = elements(SearchPick({ ...copy, value: "", options }).props.children).find(element => element.props.label !== undefined);
  expect(command?.props.label).toBe("Search materials");
});
