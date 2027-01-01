// components/mgr/e.tsx — the screen vocabulary, ported name-for-name from the
// wireframe file's `E` helper (.agents/superpowers/specs/2026-08-31-mgr-wireframes.html,
// deleted in #133 once ported) but styled as shadcn defaults: quiet surfaces, one accent,
// color only where it carries meaning (a status dot, not a filled row).
// Target sizing under a coarse pointer lives in app/globals.css, so nothing
// here sets heights. Views import shadcn parts from @/components/ui directly.
// E holds only MGR vocabulary that adds behavior or domain meaning to them:
// status tones, numeric steppers, searchPick, and the irr/del button kinds.
// Never add an E helper that only wraps a single shadcn part, and
// retire an existing one when its callers are next touched (#909).
import { DatePicker } from "@/components/mgr/date-picker";
import { HelpTip } from "@/components/mgr/help-tip";
import { DirectionIcon, Icon, type IconSvgElement } from "@/components/mgr/icon";
import { StepQuantity } from "@/components/mgr/qty";
import { SuggestInput } from "@/components/mgr/suggest-input";
import { SearchPick, type SearchPickOption } from "@/components/mgr/search-pick";
import { SortTable } from "@/components/mgr/sort-table";
import { SubmitButton, type SubmitButtonProps } from "@/components/mgr/submit-button";
import { UserAvatar } from "@/components/mgr/user-avatar";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { EmptyState } from "@/lib/mgr/empty-state";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { acceptedSuggestion } from "@/lib/mgr/suggestion-key";
import { cn } from "@/lib/utils";
import { Alert02Icon, ArrowLeft01Icon, InformationCircleIcon, SquareLock01Icon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import * as React from "react";
import { Fragment, isValidElement, type ReactNode } from "react";

/** Selected toggle painted with the primary pair instead of the faint
 *  bg-muted wash, for choices that must read at a glance (Location Uses, #493; E.chips). */
export const BRIGHT_ON = "data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";

/** Row modifiers from the wireframe: w = needs attention, ok = current, dis = gated. */
type RowClass = "" | "w" | "ok" | "dis";
/** --dot-warning / --dot-success in app/globals.css say why these are not the
 *  warning/success inks. */
const dotColor: Partial<Record<RowClass, string>> = { w: "bg-dot-warning", ok: "bg-dot-success" };
/** What the dot means, said out loud: colour alone is not a status (WCAG 1.4.1). */
const dotLabel: Partial<Record<RowClass, string>> = { w: "Needs attention", ok: "Current" };
/** 10px with a background-coloured ring, so the dot still reads as a dot on a
 *  tinted row or over the corner of a row icon. `decorative` hides it from
 *  assistive tech where words beside it already say the status (E.status), so
 *  a heading is not read as "ORD-0246 Current Submitted". */
const Dot = ({ cls, className, decorative }: { cls: RowClass; className?: string; decorative?: boolean }) => (dotColor[cls] ? (
  <span className={cn("size-2.5 shrink-0 rounded-full ring-2 ring-background", dotColor[cls], className)} {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": dotLabel[cls] })} />
) : null);
/** A row's leading mark. A Hugeicons icon is an array; an element is already
 *  media (E.face). With an icon the status rides its corner rather than the
 *  title line — a dot before the title indents the title away from its
 *  description — and the positioning wrapper costs a node only when there is
 *  a dot to hang. With no icon it is the dot alone. Today's table uses it too. */
export const RowMedia = ({ icon, cls }: { icon?: IconSvgElement | React.ReactElement; cls: RowClass }) => {
  if (!icon) return <Dot cls={cls} />;
  const glyph = isValidElement(icon) ? icon : <Icon icon={icon} size={24} />;
  return dotColor[cls] ? (
    <span className="relative">{glyph}<Dot cls={cls} className="-top-1 -right-1 absolute" /></span>
  ) : glyph;
};
/** A vessel tile's text and fill bar. `f` is percent full: the bar says a whole
 *  percent and stays in the progress range, because a tank recorded outside its
 *  capacity (before #488) still shows its real bbl in `s`. Stock shadcn Progress
 *  spends `value` on the bar's width only, so aria-valuenow carries the same
 *  bounded number to a reader. */
const TileContent = ({ n, s, g, w, f }: { n: React.ReactNode; s: React.ReactNode; g?: React.ReactNode; w?: 0 | 1; f?: number }) => {
  const full = f == null ? undefined : Math.round(Math.max(0, Math.min(f, 100)));
  return (<>
    <span className="flex max-w-full items-center gap-1.5 font-medium text-sm leading-none">{w ? <Dot cls="w" /> : null}{n}</span>
    <span className="max-w-full text-muted-foreground text-sm leading-normal">{s}</span>
    {g ? <span className="max-w-full text-muted-foreground text-sm leading-normal">{g}</span> : null}
    {full != null && <Progress value={full} aria-valuenow={full} aria-label="Fill" className="mt-1" />}
  </>);
};

/** shadcn pins ItemMedia to the title line whenever a row has a description. That
 *  read top-heavy once row icons went to 24px (and always did for a face), so media
 *  centres against the whole row instead. */
const CENTER_MEDIA = "group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center";
/** Button kinds: p = primary, g = secondary/outline, ghost = quiet, irr = irreversible
 *  but still a record (teal), del = takes something away (red); " disabled" suffix draws a gated action.
 *  Teal is for a write you meant to make; red is for a loss: ending a membership,
 *  cancelling an order, breaking an integration, discarding queued work, kicking a keg. */
type BtnBase = "p" | "g" | "ghost" | "irr" | "del";
type BtnKind = BtnBase | `${BtnBase} disabled`;

/** A row is a tap target when its trailing slot declares `data-tap`: the Open
 *  chevron (E.nav) or a verb (E.act). A switch or a stepper there is its own
 *  control, so the row around it keeps the plain cursor. Read by CSS on the
 *  row, never by inspecting the child. Its hover fill is padded past the
 *  text, and the matching negative margin keeps the text on the column edge
 *  (w-auto replaces Item's w-full so both margins widen the row). */
const TAP_ROW = "has-[[data-tap]]:cursor-pointer has-[[data-tap]]:select-none has-[[data-tap]]:hover:bg-accent/50 has-[[data-tap]]:-mx-4 has-[[data-tap]]:w-auto has-[[data-tap]]:px-4";
/** Opt in for primary row navigation, never a destructive action. Translation
 *  would make the pressed link its cover's containing block instead of the row. */
export const ROW_LINK_COVER = "after:absolute after:inset-0 active:not-aria-[haspopup]:translate-none";
/** A small text link's tap area on a touch screen, widened without moving the text (the Switch does the same).
 *  The caller adds the vertical reach, toward the side with no other link or text to cover. */
export const TOUCH_HIT = "relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-3";

/** Keys the fields itself, so callers pass bare elements. The index is the
 *  identity because a field group is a fixed, ordered list — never reordered,
 *  filtered, or conditionally dropped. Children.toArray cannot do this job:
 *  React validates the caller's array for keys before this function runs, so
 *  it has already warned by the time toArray gets to re-key the clones. */
const fieldGrid = (fields: React.ReactNode[], className: string) => (
  <div className={cn("grid gap-2 [&>*]:min-w-0", className)}>
    {fields.map((field, i) => <Fragment key={i}>{field}</Fragment>)}
  </div>
);

/** What a live adapter passes to make a field its own: an onChange, or none
 *  with `disabled` for a read-out that must not look editable. Fixtures pass
 *  nothing and draw a default value. */
export type FieldControls = Pick<React.InputHTMLAttributes<HTMLInputElement>, "id" | "name" | "disabled" | "required" | "readOnly" | "min" | "max" | "step" | "minLength" | "maxLength" | "pattern" | "placeholder" | "autoComplete" | "autoFocus" | "inputMode" | "aria-label" | "aria-invalid" | "aria-describedby" | "form" | "onBlur"> & {
  onChange?: (value: string) => void;
  /** Inline row controls already have visible context. */
  hideLabel?: boolean;
  /** A number field in a dense sheet (Recipe numbers): the input alone under a small label, without the
   *  −/+ buttons. The arrow keys still step it. Only E.edit's number type reads it. */
  compact?: boolean;
  /** −/+ and the arrow keys move a number field by its own `step`, not by one: for a range so narrow that one jumps
   *  across it (a malt's extract potential, 1 to 1.05). Only E.edit's number type reads it. */
  fineStep?: boolean;
  /** Where a blank number starts stepping; null keeps it blank until typed. Undefined preserves the usual zero start. */
  startingValue?: number | null;
  /** What is wrong with the value, shown under the field (#1121). The field is
   *  marked invalid; pass `id` too, so the message (`${id}-error`) is linked.
   *  Pass it once the user has left the field (`onBlur`), not while typing. */
  error?: string;
  /** A line under a text or number field that is not an error; an error replaces it. A sentence describes the field, so
   *  pass `id` too, to link it. A node, such as a near-duplicate name warning, says itself. */
  note?: ReactNode;
  /** What the field means, behind an ⓘ beside its label (E.help). Not drawn with `hideLabel`. */
  help?: ReactNode;
};

/** A picker with nothing to offer says so, and where the missing record is
 *  made (#1123). With
 *  no `label` there is no link: `text` then names who can add the record.
 *  Draft editors can set `target` to keep unsaved work open during setup. */
export type PickEmpty = { text: string; href?: string; label?: string; target?: "_blank" };

/** One aria-describedby value from several optional ids. */
export const describedBy = (...ids: (string | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/** A field's error wiring: the invalid flag and description for the control,
 *  and the FieldError message under it. */
function fieldError(controls?: Pick<FieldControls, "id" | "error" | "aria-invalid" | "aria-describedby">) {
  const errorId = controls?.error && controls.id ? `${controls.id}-error` : undefined;
  return {
    invalid: controls?.error ? true : controls?.["aria-invalid"],
    describedBy: describedBy(controls?.["aria-describedby"], errorId),
    message: controls?.error ? <FieldError id={errorId}>{controls.error}</FieldError> : null,
  };
}

/** A heading or label with its ⓘ (E.help) on the same line, outside it, so the name reads as its text alone. */
const withHelp = (name: ReactNode, help: ReactNode, className?: string) =>
  help ? <div data-help className={cn("flex items-center gap-1", className)}>{name}{help}</div> : name;

/** A field's label, and the ⓘ for its `help`. */
export const fieldLabel = (label: string, help: ReactNode, attributes?: React.ComponentProps<typeof FieldLabel>) =>
  withHelp(<FieldLabel {...attributes}>{label}</FieldLabel>, help && E.help(help, `About ${label}`));

/** The empty note under a picker, outside the control, so a disabled or
 *  unopenable picker still explains itself. */
const emptyNote = (empty: PickEmpty, id?: string) => (
  <FieldDescription id={id}>
    {empty.text}{empty.label ? <> <Link href={empty.href ?? "#"} prefetch={rowLinkPrefetch(empty.href ?? "#")} target={empty.target} rel={empty.target ? "noopener" : undefined}>{empty.label}</Link></> : null}
  </FieldDescription>
);

export const E = {
  /** Page title. `action` is a list-create button (New order, New customer):
   *  full-width under the title on the phone, on the title row from md up.
   *  No subtitle slot: a title that needs one is the wrong title. `help` (E.help) sits beside it. */
  hd: (t: React.ReactNode, action?: React.ReactNode, help?: React.ReactNode) => {
    const title = withHelp(<h1 className="text-lg font-semibold">{t}</h1>, help);
    if (!action) return title;
    return (
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        {title}
        {action}
      </div>
    );
  },
  /** A detail screen's header: an arrow link to the parent area above the title.
   *  `action` is the same list-create slot `hd` takes; `href` is where the
   *  arrow goes. `help` (E.help)
   *  sits beside the title, outside the h1, so the heading reads as the title alone.
   *  The action shares the title's line when it fits; a full-width E.btn wraps under it on a phone. */
  back: (to: React.ReactNode, title: React.ReactNode, action?: React.ReactNode, href = "#", help?: React.ReactNode) => {
    const head = (
      <div className="flex flex-col gap-1">
        <Link href={href} prefetch={rowLinkPrefetch(href)} className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", TOUCH_HIT, "pointer-coarse:after:-top-4 pointer-coarse:after:-bottom-1")}><Icon icon={ArrowLeft01Icon} />{to}</Link>
        {withHelp(<h1 className="text-lg font-semibold">{title}</h1>, help)}
      </div>
    );
    if (!action) return head;
    return (
      <div className="flex flex-wrap items-end justify-between gap-2 md:flex-row md:items-center">
        {head}
        {action}
      </div>
    );
  },
  /** A group heading, larger than `ttl`: the beer over its formats on Confirm order, the ship date on Pick sheet, the one Gravity unit section on Units. Both render h2, so the `ttl`s after it sit beside it in the outline. */
  group: (t: React.ReactNode, help?: React.ReactNode) => withHelp(<h2 className={cn("text-base font-semibold", !help && "mt-3")}>{t}</h2>, help, "mt-3"),
  /** `id` makes the title an anchor: scroll-m keeps it clear of the sticky header, and the tabIndex lets focus follow a link to it. `help` (E.help) sits beside it. */
  ttl: (t: React.ReactNode, id?: string, help?: React.ReactNode) => withHelp(<h2 id={id} tabIndex={id ? -1 : undefined} className={cn("text-sm font-medium text-muted-foreground", !help && "mt-2", id && "scroll-m-20")}>{t}</h2>, help, "mt-2"),
  /** `icon` says which kind of thing a row is — only in lists that mix kinds
   * (Today, search); a homogeneous list gets none (docs/plans/hugeicons.md §3). */
  /** No box (#909 §2E): the row's text sits flush with the column's headings
   *  and fields. A row cannot see its neighbour, so the hairline between
   *  consecutive rows is CSS in app/globals.css, keyed on `data-row`.
   *  foot: fields that belong to this row, drawn inside it on their own
   *  line. A lot code and a best-by are facts about the line being received,
   *  so they sit in it; listing them after the row made the reader match
   *  "Citra lot" to a Citra row by name. Item is flex-wrap, so the footer
   *  takes a full line without any layout of its own. It draws no rule of
   *  its own: one would read as the hairline between rows and cut the line's
   *  fields away from it. */
  row: (t: React.ReactNode, s: React.ReactNode = "", n: React.ReactNode = "", cls: RowClass = "", icon?: IconSvgElement | React.ReactElement, foot?: React.ReactNode) => (
    <Item data-row data-gated={cls === "dis" || undefined} className={cn("relative rounded-none border-0 px-0", cls === "dis" ? "cursor-not-allowed" : TAP_ROW)}>
      {(icon || dotColor[cls]) && (
        <ItemMedia className={CENTER_MEDIA}>
          <RowMedia icon={icon} cls={cls} />
        </ItemMedia>
      )}
      <ItemContent>
        <ItemTitle>{t}</ItemTitle>
        {s ? <ItemDescription>{s}</ItemDescription> : null}
      </ItemContent>
      {n ? <ItemActions>{typeof n === "string" ? <span className="text-sm text-muted-foreground">{n}</span> : n}</ItemActions> : null}
      {foot ? <ItemFooter className="flex-col items-stretch gap-2">{foot}</ItemFooter> : null}
    </Item>
  ),
  /** Soft-filled workflow entry (primary and destructive are text-only in dark). Tone describes
   *  the action, independently of row status.
   *  `href` makes it a link on a live page, `onClick` a button that acts in place.
   *  `disabled` holds an in-place action while its command runs.
   *  `linkClassName` styles only live links, including opt-in whole-row covers.
   *  A link to a record page is not prefetched (lib/mgr/row-link-prefetch.ts).
   *  Primary and destructive keep their 10% tint on hover: the tap row's hover wash already
   *  darkens underneath, and a deeper tint drops the text below AA (#1041). Dark mode drops
   *  that tint, at rest and on hover: it pulled the text below AA when hovered on every surface,
   *  and at rest on popovers (#1065). Success, attention and info restate their hover fill under
   *  dark:, or the ghost Button's dark:hover:bg-muted/50 replaces it and hovered attention text
   *  falls below AA on cards. */
  act: (t: React.ReactNode, tone: "primary" | "success" | "attention" | "info" | "destructive" = "primary", href?: string, onClick?: () => void, disabled?: boolean, linkClassName?: string) => (
    <Button variant="ghost" size="sm" type="button" data-row-action data-tap asChild={Boolean(href)} onClick={onClick} disabled={disabled} className={cn(
      href && linkClassName,
      tone === "destructive" && "bg-destructive/10 text-destructive hover:bg-destructive/10 hover:text-destructive dark:bg-transparent dark:hover:bg-transparent",
      tone === "primary" && "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary dark:bg-transparent dark:hover:bg-transparent",
      tone === "success" && "bg-success text-success-foreground hover:bg-success/80 hover:text-success-foreground dark:hover:bg-success/80",
      tone === "attention" && "bg-attention text-attention-foreground hover:bg-attention/80 hover:text-attention-foreground dark:hover:bg-attention/80",
      tone === "info" && "bg-info text-info-foreground hover:bg-info/80 hover:text-info-foreground dark:hover:bg-info/80",
    )}>{href ? <Link href={href} prefetch={rowLinkPrefetch(href)}>{t}</Link> : t}</Button>
  ),
  /** A row button's label: the verb on screen, then the row's name for a screen reader, so a list of
   *  Pick buttons reads "Pick ORD-0042", "Pick ORD-0043". Hidden text rather than aria-label keeps the
   *  visible verb first in the name, which voice control needs. */
  verb: (verb: React.ReactNode, name: string) => <>{verb}<span className="sr-only"> {name}</span></>,
  /** A status word. Not a button; `href` makes it a jump to the section that explains it. */
  status: (t: React.ReactNode, tone: "ok" | "w" | "" = "", href?: string) => {
    const body = <>{tone === "ok" ? <Dot cls="ok" decorative /> : null}{t}</>;
    return (
      <Badge variant={tone === "w" ? "secondary" : "outline"} className={cn("gap-1.5", tone === "w" && "bg-warning text-warning-foreground [a]:hover:bg-warning/80")} asChild={Boolean(href)}>
        {href ? <a href={href}>{body}</a> : body}
      </Badge>
    );
  },
  /** An on/off setting. */
  sw: (on: boolean, label: string, onChange?: (checked: boolean) => void, disabled = false, accessibility?: Pick<React.AriaAttributes, "aria-describedby">) => <Switch {...(onChange ? { checked: on, onCheckedChange: onChange } : { defaultChecked: on })} aria-label={label} disabled={disabled} {...accessibility} />,
  /** Fills the phone column; hugs the label from md up (`w-fit`, not `w-auto`:
   *  a column flex item with width:auto still stretches). Entry cards override
   *  back to full-width because they stay a phone-width column on the desk.
   */
  btn: (t: React.ReactNode, k: BtnKind = "p", href?: string, onClick?: () => void, attributes?: { type?: "button" | "submit" }) => {
    const [kind, disabled] = k.split(" ") as [BtnBase, string?];
    return (
      <Button
        {...attributes}
        variant={kind === "g" ? "outline" : kind === "ghost" ? "ghost" : kind === "del" ? "destructive" : "default"}
        disabled={Boolean(disabled)}
        type={attributes?.type ?? (onClick ? "button" : undefined)}
        onClick={onClick}
        asChild={Boolean(href) && !disabled}
        className={cn(
          // A lone verb sits where a group would end: right, on the desk.
          "w-full md:w-fit md:self-end",
          kind === "irr" && "bg-irreversible text-irreversible-foreground hover:bg-irreversible/90",
        )}
        {...(kind === "irr" ? { "data-variant": "irreversible" } : {})}
      >
        {href && !disabled ? <Link href={href} prefetch={rowLinkPrefetch(href)}>{t}</Link> : t}
      </Button>
    );
  },
  /** A row of buttons; a tuple may add an href, which makes that button a link. */
  btns: (arr: (React.ReactNode | [React.ReactNode, BtnKind, string?])[], c: "c2" | "c3" = "c2") => (
    <div className={cn("grid gap-2 md:flex md:flex-wrap md:justify-end", c === "c3" ? "grid-cols-3" : "grid-cols-2")}>
      {arr.map((v, i) => (
        <React.Fragment key={i}>{Array.isArray(v) ? E.btn(v[0], v[1], v[2]) : E.btn(v)}</React.Fragment>
      ))}
    </div>
  ),
  num: (v: React.ReactNode, s: React.ReactNode) => (
    <div>
      <div className="text-2xl font-semibold">{v}</div>
      <div className="text-xs text-muted-foreground">{s}</div>
    </div>
  ),
  face: ({ name, className }: { name: string; className?: string }) => (
    <UserAvatar name={name} className={className} />
  ),
  /** A forward arrow read as "to"; null draws it decorative (aria-hidden). */
  arrow: (label: string | null = "to") => <DirectionIcon label={label} />,
  /** One choice of a few, drawn borderless (the owner rejects bordered controls); the chosen chip
   *  takes the primary fill (BRIGHT_ON), since the default bg-muted wash barely shows on the page.
   *  With `on` at -1 nothing is chosen yet. */
  chips: (arr: string[], on = 0, controls?: { onChange: (index: number) => void; disabled?: boolean; label?: string }) => (
    <ToggleGroup type="single" {...(controls ? { value: arr[on] ?? "", onValueChange: (value: string) => { if (value) controls.onChange(arr.indexOf(value)); }, disabled: controls.disabled, "aria-label": controls.label } : { defaultValue: arr[on] })} size="sm" className="flex-wrap justify-start">
      {arr.map((c) => (
        <ToggleGroupItem key={c} value={c} className={BRIGHT_ON}>{c}</ToggleGroupItem>
      ))}
    </ToggleGroup>
  ),
  /** Commit; inside a CommandForm the row sticks to the foot of the scroll (PINNED_ROW), so the verb stays on screen.
   *  Stacked on the phone, right-aligned on the desk — same as CommandFormFooter.
   *  `className` adjusts the row for one form (READING_PIN). */
  pin: (t: React.ReactNode, className?: string) => (
    <div data-pin className={cn("flex flex-col gap-2 md:flex-row md:justify-end", className)}>
      {t}
    </div>
  ),
  /** A form's submit, withheld while `submitting` or while `reason` (from
   *  submitReason, lib/mgr/submit-reason.ts: "Still needed: …") names what is
   *  missing; the reason is printed beside it and linked by aria-describedby
   *  (#1122). `id` names the button, and the reason is `${id}-reason`. Other
   *  options are passed to the Button (variant, className, form). */
  submit: (label: React.ReactNode, options: Omit<SubmitButtonProps, "label">) => <SubmitButton label={label} {...options} />,
  tape: (arr: [React.ReactNode, React.ReactNode?][]) => (
    <ol className="ml-1 flex flex-col gap-1 border-l-2 pl-3 font-mono text-xs text-muted-foreground">
      {arr.map(([a, b], i) => (
        <li key={i} className="flex justify-between gap-2 [overflow-wrap:anywhere]">
          <span className="text-foreground">{a}</span>
          <span>{b ?? ""}</span>
        </li>
      ))}
    </ol>
  ),
  /** A read-only pair, as a definition list: the label names the value for a
   *  screen reader, which a pair of spans does not. Not Item — that is a row
   *  with its own border and inset, and these sit flush inside one.
   *  `help` (E.help) sits beside the label; the label can be a node, so it cannot name the ⓘ itself. */
  fld: (k: React.ReactNode, v: React.ReactNode, help?: React.ReactNode) => (
    <dl className="flex items-center justify-between gap-4 py-2 text-sm">
      {/* A long value may not squeeze a short label ("Ship to") onto two lines. */}
      <dt className="min-w-20 text-muted-foreground wrap-break-word">{withHelp(k, help)}</dt>
      <dd className="text-right">{v}</dd>
    </dl>
  ),
  /** A quiet text link. A page opens in place; a jump on the same page ("#…") stays the browser's, which also moves focus. */
  link: (t: React.ReactNode, href = "#") => {
    const className = "text-sm text-muted-foreground underline";
    return href.startsWith("#") ? <a href={href} className={className}>{t}</a> : <Link href={href} prefetch={rowLinkPrefetch(href)} className={className}>{t}</Link>;
  },
  /** " Call (610) 555-0142." with the number as a phone link: ends a portal note that tells the buyer to contact the brewery. */
  call: (phone: string) => <> Call <a href={`tel:${phone}`} className="underline">{phone}</a>.</>,
  /** An editable field. type is the native input type; "date" pops the calendar
   *  (DatePicker), which honors `max` as the last day it offers. */
  edit: (label: string, value: string, type: React.HTMLInputTypeAttribute = "text", suggestions?: string[], controls?: FieldControls) => {
    // `error` is drawn under the field (fieldError), never passed to the input.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { onChange, hideLabel, compact, fineStep, startingValue, error: _error, note, help, ...rest } = controls ?? {};
    const error = fieldError(controls);
    const noteId = typeof note === "string" && rest.id && !error.message ? `${rest.id}-note` : undefined;
    const message = error.message ?? (typeof note === "string" ? <FieldDescription id={noteId}>{note}</FieldDescription> : note);
    const attributes = { ...rest, "aria-invalid": error.invalid, "aria-describedby": describedBy(error.describedBy, noteId) };
    if (type === "date") return <><DatePicker label={label} help={help && E.help(help, `About ${label}`)} defaultValue={value} value={onChange ? value : undefined} onChange={onChange} disabled={controls?.disabled} required={controls?.required} name={controls?.name} max={controls?.max === undefined ? undefined : String(controls.max)} invalid={error.invalid} aria-describedby={error.describedBy} />{error.message}</>;
    // A whole number (a contract quantity, an overdue threshold) is counted,
    // not typed: the same −/+ stepper Weekly count uses. Under its own label on
    // a phone the stepper fills the field, like the text fields around it.
    if (type === "number") {
      return (
        <Field data-disabled={attributes.disabled} data-invalid={attributes["aria-invalid"]} className={hideLabel || compact ? undefined : "max-md:[&_[data-slot=button-group]]:w-full"}>
          {!hideLabel && fieldLabel(label, help, { htmlFor: attributes.id, className: compact ? "font-normal text-muted-foreground text-xs" : undefined })}
          {E.stq(Number(value) || 0, label, { ...attributes, value, onChange, compact, fineStep, startingValue, step: controls?.step ?? "any", required: controls?.required ?? false })}
          {message}
        </Field>
      );
    }
    const field = { type, "aria-label": label, ...attributes };
    return (
      <Field data-disabled={attributes.disabled} data-invalid={attributes["aria-invalid"]}>
        {!hideLabel && fieldLabel(label, help, { htmlFor: attributes.id })}
        {/* Suggestions open from the shadcn combobox; typing anything else is still accepted. */}
        {suggestions?.length
          ? <SuggestInput suggestions={suggestions} value={value} onChange={onChange} {...field} />
          : <Input {...field} {...(onChange ? { value, onChange: (event) => onChange(event.target.value) } : { defaultValue: value })} />}
        {message}
      </Field>
    );
  },
  /** Short field pairs sit side by side on desk; larger groups fit four on desk
   *  and two on phone. The frame is an iframe, so md: is the frame width.
   *  Pass bare fields — the grid keys them. Pass the same fields in the same
   *  order on every render; a conditional field would shift the index keys. */
  cols: (...fields: React.ReactNode[]) => fieldGrid(
    fields,
    fields.length > 2 ? "grid-cols-2 md:grid-cols-4 md:gap-x-6" : "md:grid-cols-2 md:gap-x-6",
  ),
  /** Fields that read as one phrase (a quantity, its unit, and what it is per)
   *  stay on one line at every width; three at most, or the phone can’t.
   *  Keyed by the grid, and fixed in order, exactly as in cols. */
  inline: (...fields: [React.ReactNode, React.ReactNode, React.ReactNode?]) =>
    fieldGrid(fields, fields.length === 3 ? "grid-cols-3" : "grid-cols-2"),
  /** Several picked values at once: a location is often a taproom and storage
   *  and a warehouse, so the control has to admit more than one answer. Picked
   *  values fill bright (#493), and like E.chips the options have no border.
   *  `description` is drawn under the group; pass its id as aria-describedby. */
  picks: (label: string, values: string[], options: (string | { value: string; label: string })[], controls?: { onChange?: (values: string[]) => void; disabled?: boolean; "aria-invalid"?: boolean; "aria-describedby"?: string; description?: ReactNode; help?: ReactNode }) => (
    <Field data-disabled={controls?.disabled} data-invalid={controls?.["aria-invalid"]}>
      {fieldLabel(label, controls?.help)}
      <ToggleGroup type="multiple" {...(controls?.onChange ? { value: values, onValueChange: controls.onChange } : { defaultValue: values })} disabled={controls?.disabled} aria-describedby={controls?.["aria-describedby"]} size="sm" aria-label={label} className="flex-wrap justify-start">
        {options.map(o => typeof o === "string" ? <ToggleGroupItem key={o} value={o} aria-invalid={controls?.["aria-invalid"]} className={BRIGHT_ON}>{o}</ToggleGroupItem> : <ToggleGroupItem key={o.value} value={o.value} aria-invalid={controls?.["aria-invalid"]} className={BRIGHT_ON}>{o.label}</ToggleGroupItem>)}
      </ToggleGroup>
      {controls?.description}
    </Field>
  ),
  /** A picked value: a Select for short fixed lists; long lists (SKU, customer) keep opening Entity picker.
   *  The trigger shows the matching option's label (so server markup names the choice) unless `displayValue` overrides it.
   *  `empty` is shown when nothing but a "" placeholder is offered.
   *  `inline` draws the pick inside a sentence (Recipe's brand): the trigger alone, as link text at the sentence's
   *  size under any pointer, with no arrow, named by `label` for a screen reader. With nothing picked, its "" option's
   *  words ("No brand yet") keep the link colour and stay underlined, so they read as something to pick and not as
   *  muted text. It draws no label, description, note or error.
   *  `suggestion` is a value the user has not picked yet (a kind guessed from a name): while nothing is picked, the
   *  trigger shows its label as the muted placeholder with a "Tab" hint (hidden under a coarse pointer, which has no
   *  Tab key), a plain Tab on the trigger picks it, and its option in the open list reads "Hop · suggested".
   *  It needs `id`, which names its screen-reader line (`${id}-suggestion`); without an id it is ignored. */
  pick: (label: string, value: string, options: readonly (string | { value: string; label: string; disabled?: boolean })[], controls?: FieldControls & { forward?: boolean; displayValue?: ReactNode; description?: ReactNode; empty?: PickEmpty; inline?: boolean; suggestion?: { value: string; label: string } }) => {
    const empty = controls?.empty && !options.some((o) => (typeof o === "string" ? o : o.value) !== "") ? controls.empty : undefined;
    const emptyId = empty && controls?.id ? `${controls.id}-empty` : undefined;
    const suggestion = controls?.suggestion && controls.id && value === "" ? controls.suggestion : undefined;
    const suggestionId = suggestion ? `${controls?.id}-suggestion` : undefined;
    const error = fieldError(controls);
    const items = options.map((o) => typeof o === "string" ? { value: o, label: o } : o);
    const select = (
      <Select {...(controls?.onChange ? { value, onValueChange: (next) => controls.onChange?.(next === "__empty_field__" ? "" : next) } : { defaultValue: value })} disabled={controls?.disabled} required={controls?.required} name={controls?.name} form={controls?.form}>
        <SelectTrigger id={controls?.id} aria-label={controls?.["aria-label"] ?? label} aria-describedby={describedBy(error.describedBy, emptyId, suggestionId)} aria-invalid={error.invalid}
          // Runs before Radix's own handler, which opens only on Space, Enter and the arrows, so Tab is ours.
          // Without onChange Tab moves on as usual instead of being swallowed.
          onKeyDown={suggestion && controls?.onChange ? (event) => {
            const accepted = acceptedSuggestion(event, value, suggestion.value);
            if (accepted === null) return;
            event.preventDefault();
            controls.onChange?.(accepted);
          } : undefined}
          className={cn(controls?.forward && "[&_svg:last-child]:hidden", controls?.inline && "inline h-auto! min-h-0! rounded-sm border-0 p-0 align-baseline text-[length:inherit] text-primary whitespace-normal underline-offset-4 hover:underline data-placeholder:text-primary data-placeholder:underline bg-transparent! [&_svg]:hidden *:data-[slot=select-value]:inline")}><SelectValue placeholder={suggestion ? <>{suggestion.label}<span aria-hidden className="ml-2 text-xs pointer-coarse:hidden">Tab</span></> : options.find((o): o is { value: string; label: string } => typeof o !== "string" && o.value === "")?.label ?? controls?.placeholder}>{controls?.displayValue ?? items.find((o) => o.value === value)?.label}</SelectValue>{controls?.forward ? <DirectionIcon label="Open" /> : null}</SelectTrigger>
        <SelectContent><SelectGroup>{items.map((o) => (
          <SelectItem key={o.value} value={o.value || "__empty_field__"} disabled={o.disabled}>
            {o.value === suggestion?.value ? <>{o.label}<span className="text-muted-foreground">· suggested</span></> : o.label}
          </SelectItem>
        ))}</SelectGroup></SelectContent>
        {suggestion ? <span id={suggestionId} className="sr-only">Suggested: {suggestion.label}. Press Tab or choose it in the list to accept.</span> : null}
      </Select>
    );
    if (controls?.inline) return select;
    return (
    <Field data-disabled={controls?.disabled} data-invalid={error.invalid} data-required={controls?.required}>
      {!controls?.hideLabel && fieldLabel(label, controls?.help, { htmlFor: controls?.id })}
      {select}
      {controls?.description}
      {empty && emptyNote(empty, emptyId)}
      {error.message}
    </Field>
    );
  },
  /** A picked value from a list too long for a Select (materials): the trigger opens a
   *  searchable sheet (phone) or dialog (desk). `placeholder` is the trigger text when
   *  nothing is picked; `selectedLabel` names a retained value missing from `options`.
   *  With no options the open list says "No … to choose yet", never "No matching …";
   *  `empty` adds the note and link under the trigger. */
  searchPick: (label: string, value: string, options: SearchPickOption[], controls?: Pick<FieldControls, "id" | "disabled" | "placeholder" | "hideLabel" | "onChange" | "aria-describedby" | "help"> & { selectedLabel?: string; outlined?: boolean; empty?: PickEmpty }) => {
    const empty = options.length ? undefined : controls?.empty;
    const emptyId = empty && controls?.id ? `${controls.id}-empty` : undefined;
    return (
    <Field data-disabled={controls?.disabled}>
      {!controls?.hideLabel && fieldLabel(label, controls?.help, { htmlFor: controls?.id })}
      <SearchPick label={label} value={value} options={options} onChange={controls?.onChange} id={controls?.id} disabled={controls?.disabled} errorId={describedBy(controls?.["aria-describedby"], emptyId)} selectedLabel={controls?.selectedLabel} outlined={controls?.outlined}
        title={label} placeholder={controls?.placeholder ?? `Select ${label.toLowerCase()}`} searchPlaceholder={`Search ${label.toLowerCase()}`} noMatchMessage={`No matching ${label.toLowerCase()}`} emptyMessage={controls?.empty?.text ?? `No ${label.toLowerCase()} to choose yet`} />
      {empty && emptyNote(empty, emptyId)}
    </Field>
    );
  },
  // The amber box and the quiet box differed only by tint; the glyph is the
  // second channel, so the difference survives a dim screen or a colorblind eye.
  note: (t: React.ReactNode, role: "note" | "alert" = "note") => (
    // A warm card, sitting at the same lift off the page as a plain Alert's
    // bg-card, so attention is carried by the amber ink and rule rather than by
    // a filled panel competing with the row beside it.
    <Alert role={role} className="border-warning-foreground/40 bg-warning text-warning-foreground">
      <Icon icon={Alert02Icon} />
      {/* text-pretty, not shadcn's text-balance: balancing shortens every line to
          even them up, so a two-line note reads as a narrow block in a wide card. */}
      <AlertDescription className="text-pretty text-warning-foreground">{t}</AlertDescription>
    </Alert>
  ),
  /** What something means, behind an ⓘ (components/mgr/help-tip.tsx) that takes no line of its own. It goes in the
   *  `help` slot of E.hd, E.back, E.group and E.ttl, or after a label the caller draws; a field takes its text as
   *  `help` and names the ⓘ itself. `label` says what it explains ("About Terms"). What a person must know before they
   *  act stays in view: E.note for a caution, E.info for a consequence. */
  help: (t: React.ReactNode, label = "About this page") => <HelpTip label={label}>{t}</HelpTip>,
  info: (t: React.ReactNode, role: "note" | "alert" = "note") => (
    <Alert role={role} className="border-info-foreground/40 bg-info text-info-foreground">
      <Icon icon={InformationCircleIcon} />
      <AlertDescription className="text-pretty text-info-foreground">{t}</AlertDescription>
    </Alert>
  ),
  /** Plain muted text, or nothing, for the caller's always-mounted role="status"
   *  region, so a screen reader hears the change politely. E.info and E.note
   *  default to static notes; only explicit errors use their alert role. */
  polite: (t: React.ReactNode) => (t ? <p className="text-sm text-muted-foreground">{t}</p> : null),
  /** Status tiles. `actions` sit under a tile's facts; with an `href` too, the facts stay the link. `wide` tiles fit a longer facts line. */
  tiles: (arr: [React.ReactNode, React.ReactNode, React.ReactNode?, (0 | 1)?, number?, string?, React.ReactNode?][], wide = false) => (
    <ItemGroup className={cn("grid grid-cols-2 gap-2", wide ? "md:grid-cols-[repeat(auto-fill,minmax(210px,1fr))]" : "md:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]")}>
      {arr.map(([n, s, g, w, f, href, actions], i) => {
        const content = <TileContent {...{ n, s, g, w, f }} />;
        const facts = href ? <Link href={href} prefetch={rowLinkPrefetch(href)} className="flex min-w-0 max-w-full flex-col gap-0.5">{content}</Link> : content;
        return (
          <Item key={i} variant="outline" size="sm" className="min-w-0 flex-col items-start gap-0.5 wrap-anywhere" asChild>
            {actions ? <div>{facts}{actions}</div> : href ? facts : <button type="button">{content}</button>}
          </Item>
        );
      })}
    </ItemGroup>
  ),
  /** A small fixed table whose headers sort its rows and remember the last
   *  sort per browser (components/mgr/sort-table.tsx). `{ sortable: false }`
   *  keeps the given row order, for rows whose position carries meaning. */
  tbl: (hd: React.ReactNode[], rows: React.ReactNode[][], align?: ("l" | "r")[], opts?: { sortable?: false }) => (
    <SortTable headers={hd} rows={rows} align={align} sortable={opts?.sortable} />
  ),
  /** A blank list: one line saying so, and the list's create action centered
   *  under it, not at the page's foot. No helper sentence (lib/mgr/empty-state.ts). */
  blank: (t: React.ReactNode | EmptyState, icon?: IconSvgElement, action?: React.ReactNode) => {
    const title = t && typeof t === "object" && "title" in t ? (t as EmptyState).title : t as React.ReactNode;
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          {icon && <EmptyMedia variant="icon"><Icon icon={icon} size={20} /></EmptyMedia>}
          <EmptyTitle>{title}</EmptyTitle>
        </EmptyHeader>
        {action && <EmptyContent className="md:*:self-center">{action}</EmptyContent>}
      </Empty>
    );
  },
  stq: (v: number, label = "Quantity", controls?: FieldControls & { value: string }) => <StepQuantity label={label} defaultValue={String(v)} min={controls ? controls.min : 0} step={controls ? controls.step : 1} {...controls} required={controls ? controls.required !== false : false} />,
  /** A blocked action and the reason it is blocked; a feature that does not exist gets no row. */
  gated: (t: React.ReactNode, why: React.ReactNode) => E.row(t, why, "", "dis", SquareLock01Icon),
  /** A row that opens something. `href` makes the whole row the link, as E.act
   *  and E.btn already do.
   *  A link to a record page is not prefetched (lib/mgr/row-link-prefetch.ts). */
  nav: (t: React.ReactNode, s: React.ReactNode = "", cls: RowClass = "", icon?: IconSvgElement | React.ReactElement, href?: string) => {
    const row = E.row(t, s, <span data-tap><DirectionIcon label="Open" /></span>, cls, icon);
    return href ? <Link href={href} prefetch={rowLinkPrefetch(href)} className="block">{row}</Link> : row;
  },
  sp: () => <div className="flex-1" />,
};
