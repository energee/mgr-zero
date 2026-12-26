# MGR — UI layout decisions

Date: 2026-08-31
Status: Built. The screen inventory it once described was retired 2026-12-13 (#2012, `docs/plans/screen-inventory-retirement.md`). The live routes own layout, `lib/mgr/nav.ts` owns navigation, `lib/commands/registry.ts` owns operations, and `.agents/ARCHITECTURE.md` "Choosing a screen control" owns which control to use. This file keeps the reasons and rules those do not state.

Code comments and `brewing-domain.md` cite these section numbers, so they stay. §4 (area table) and §7 (build order) shipped and were removed.

## 1. Who is holding the device, and where

| Person | Device and conditions | Most frequent task |
|---|---|---|
| Cellar / brewer | Phone, one hand, wet gloves, tank-side, wifi drops behind stainless | Log a gravity/temp reading |
| Warehouse | Phone in a cooler; sometimes a wall tablet | Pick an order |
| Taproom lead | Phone, end of shift | Record the weekly count |
| Sales / admin | Laptop; phone when out | Confirm an order |
| Wholesale customer | Phone, at their bar, ordering for the week | Repeat or place an order |
| Delivery driver | Phone, in the truck | Confirm a delivery |

- The split is posture, not role. Anything done standing is phone-first. Anything done sitting is desk-first but stays usable on a phone.
- Viewport width chooses the phone or desk layout. `(pointer: coarse)` separately chooses control size, so a wall tablet gets the desk layout with glove-safe targets.
- The driver is a persona, not a staff role. A driver holds `warehouse`, and running a route also requires being its assigned driver or an Admin.

**Counting taps.** Count every tap, keypad key and final write button from the role's landing page. The "≤2 interactions" promise covers only an unambiguous, prefilled action there, or Ask MGR after the sentence is typed. Never claim it for a short pick, a count, or any entry with several numbers. A warning adds a review step instead of hiding the risk.

## 2. Input model: say it, check it, commit it

Forms, quick actions and Ask MGR are three entrances to the same registered command.

- **Forms are required and first-class.** Every area can open its form cold, and every Ask MGR proposal offers **Open as form**. The form's verb button is the confirmation. Add another dialog only where a destructive or external write has no review screen of its own.
- **Quick actions carry only defensible defaults.** A missing identity, quantity, direction or destination opens the form. MGR never fills a risky blank by guessing.
- **People enter positive amounts.** Movement type, Increase/Decrease or From/To gives the direction, and the sign is derived. A count takes what was observed and derives the difference. The preview shows the signed effect before an append-only write.
- **What a transfer leaves behind is an explicit choice**, kept in the tank or recorded as loss. A partial transfer is never assumed to be loss.
- **A preview never invents a document number.** It says "assigned on commit".
- A lawful correction is offered by its own name, such as **Return shipment**, never as **Undo**.
- Delivery stores `signed_by` as text. The screen must not imply that a signature image is kept.

The proposal, preview and registry-field contract is in `2026-09-07-mgr-ai-chat-design.md` §2–4.

## 3. Navigation shells

Staff have four groups: Today, Beer, Work and More. They are bottom tabs on a phone and a left rail on the desk. Planned areas join a group; they do not add a fifth.

- **Today** is an inbox of things to do, not an activity feed. A row appears only when it says why action is needed now, opens a specific next action, and has a defined condition for disappearing. Standing work such as restock stays on Today or Work, never in More.
- **Beer** is physical truth. Each summary opens its own area; Beer does not grow into one long accordion.
- **Work** is what is in motion, ordered by next due date, not recent activity. Every row names its next action.
- **More** is setup and office work.
- **Search** is global and lives in the header, not in More. It also reaches lot trace.
- Something a role may not use leaves no blank gap. The registry and RLS still refuse the direct URL, which shows permission denied with a way back, never empty data.

The wholesale portal is a separate shell. It cannot reach staff tools or other customers. Its copy is for buyers: price, package, quantity, **Place order**. Staff words such as ATP never appear there, and buyers see coarse availability, never raw quantities.

## 5. Visual system

Token values, fonts and target sizes are in `app/globals.css` and `app/layout.tsx`. `tests/theme-contrast.test.ts` holds the contrast floor.

- Quiet, near-grayscale surfaces with one accent. Color appears only where it carries meaning, and never as the only signal.
- `--irreversible` is only for append-only, filed and external commits. It never decorates headings, tabs, errors, selections or ordinary saves. Sign out is destructive, not irreversible (PR #155).
- The **ledger tape** (monospaced rows, a left rule, time order) marks recorded physical truth. It is an audit surface and never implies that a row can be deleted.
- Under a coarse pointer every target is at least 48px and a primary action at least 56px.
- No primary flow depends on hover, swipe, long press or double tap.
- Copy is sentence case and names the write: **Record reading**, **Done picking**, **Ship order**. Success repeats the verb. An error says what to change and keeps what was entered.
- A row action names the write or destination. **Open** is never the universal row verb.
- An action that is unavailable for now is disabled with a human reason. An unbuilt feature is not drawn at all (#1481). Internal gate names never appear in the app.

Every screen handles these states:

| State | Required behavior |
|---|---|
| Empty | Name what is absent and offer only a next action this person may take. |
| Loading | Keep the current page. No route loading skeletons: the owner rejected them in #381, and `tests/page-loading.test.ts` pins it. |
| Error | Name the failure and whether Retry is safe. Keep entered data. |
| Offline | Show the state and the age of the data. Only commands marked `offlineReplay` enter the outbox. |
| Permission denied | Tell lost permission apart from no records, remove the write, and link back. |
| Stale | Name what changed, refresh it, and ask for a fresh confirmation. Never rebase silently. |
| Repeated request | Show the first result for the same request ID. Never add a second row. |

## 6. Component inventory

- One `AppShell` serves staff and portal. One `CommandForm` is the surface for every command form: a sheet on a phone, a dialog on the desk.
- Domain components compose shadcn primitives. No page-specific form abstraction until the rule of three proves a shared pattern.
- No component shows a status the schema does not store or derive, such as a vessel, truck-loaded, route, planning or packaging status.

## 8. Deferred and rejected

- Yeast culture tracking (pitch, harvest, brink, viability), water-salt suggestions and a mash pH estimate are not in the UI. Brew day may consume yeast as a material lot; do not draw generations as a culture ledger. Domain rules: `brewing-domain.md`.
- Moving beer into an occupied vessel keeps that vessel's batch identity. Naming the blend as a new batch derived from two parents is a schema gap, not a UI decision.
- No notification history until a schema and a registered query own it.
- No generic Undo, persisted truck-loaded flag, allocation priority field, vessel status column, or report view standing in for generator code.
- No `container_source` editor: the SKU's keg pool derives it (#809).
- Deferred on purpose: portal order-change requests, a finished-goods cycle count for the warehouse, required carrier or tracking, pick waves, CBMA settings, keg cleaning (CIP) status, a DTC shipping flow, and free-form credit memos.
- Not built: printing keg-collar or lot labels after a packaging run closes. Printing is presentation after the commit, not a write.
- Ask MGR is for platform super admins only (#1912), and the portal has none. Voice input is a possible future transport.
