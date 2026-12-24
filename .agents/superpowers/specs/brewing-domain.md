# Brewing domain rules

Lifted from MGR v1 `docs/knowledge/brewing-domain.md` (2026-08-31) and trimmed of v1
implementation detail (entity_revisions, get_ttb_report, view names). These are product
rules; when one changes, change it here first. mgr2 stores volumes in bbl and money in
integer cents (see `2026-08-31-mgr-schema-decisions.md`).

## Units & conversions

The system stores every measurement in one fixed set of "back-of-house" units, then converts to whatever unit a person prefers to see or type. Volumes are stored in barrels (1 barrel = 31 US gallons ≈ 117.35 liters ≈ 1.17 hectoliters). Weights are stored in pounds (1 pound ≈ 0.4536 kilograms). Temperatures are stored in Fahrenheit. Gravity — the density measurement that tracks how much sugar is dissolved in wort or beer — is stored in degrees Plato, and converted to Specific Gravity (the "1.0xx" number most brewers think in) using a standard brewing-industry formula.Small containers (bottles, cans) are tracked in ounces or milliliters. Ingredient and packaging-material quantities also accept everyday units like pounds, ounces, kilograms, grams, "each," and "case," with common alternate spellings (e.g., "lbs," "pounds," "ea") automatically recognized as the same thing.

User-facing volume displays are labeled **Volume**. Values of at least one barrel stay in bbl, common keg fractions use familiar bbl fractions, and smaller exact totals use the largest whole unit available: gallons before fluid ounces. Ounces describe a container, so they are only used below a gallon; a volume with no clean whole-unit conversion stays in bbl, and anything that is not a number at all reads as a dash. Stored values and every TTB report remain in bbl.

Atomic formats own entered volume and choose from the units allowed by that input (`oz`, `gal`, `bbl`, `mL`, or `L`); composed formats derive it. A SKU only associates a brand with a format. Different volume or packaging, including a different BOM, requires a different format rather than a SKU override.

## Pending brew ingredients

A brew turn with unknown ingredient use counts toward knockout and can receive readings. It is not a zero-ingredient turn. Only a confirmed revision consumes stock. Until then, a material the turn's brew day planned cannot be counted, or its use would come out twice. A pending turn keeps the batch's liquid cost unknown, even if other turns have costs. Reconciliation does not reprice packages already closed.

## BOM & packaging

A container's retail volume is always recorded for a single container unit — one can, one bottle — never as a case or pack total; the total volume of a selling format is its container's per-unit volume multiplied by the format's unit count (kegs instead carry a barrel volume directly). Every sellable package format (a case of 12oz cans, a keg, a growler) has a bill of materials: the packaging components — cans, lids, labels, boxes, kegs — required to produce one unit of that format, expressed as "quantity of material per package unit." A can format also takes one per-beer label row: the beer's own label item (`brands.label_material_id`), one label per can. A label is priced per label and read per 1,000, as the label vendor quotes it; a label order names each line from the beer as it is called now, its alias first and its name in brackets, never from the label item's stored name. Planned BOM requirements multiply planned outputs by each material line, rounding counted materials up per output before aggregating. At close, the operator confirms actual used, lost and unused quantities at explicit source bins and tracked lots. Used and lost quantities create separate negative material movements; unused quantities are observations only. Counted actuals are whole units, and measured actuals use stored base units with at most four decimal places. First-expiring stock is suggested, but a confirmed source is never silently changed. The immutable run record freezes the reviewed BOM and material facts. Materials are consumed through the packaging run as a whole, not tracked against an individual batch directly — sessions consume materials this way by design, not through any direct batch-to-material link; when a session pulls from multiple batches, the material draw is attributed to the run as a whole, and any leftover volume in a source vessel after a partial transfer is recorded as process loss rather than material consumption.

Each packaging close must conserve its own draw: frozen finished-output volume cannot exceed recorded barrels drawn by more than 0.0005 bbl (half the stored tank/draw precision). New draws must be nonnegative and finite and are rounded to three decimals before output comparison and storage. Raw input remains in request identity, and completed requests replay before new validation. Equality and excess within that tolerance are allowed per run. Tank availability uses the same tolerance; the batch-total check independently refuses any negative residual. A failed close commits no lot, output, material consumption or command-request claim.

## Loss accounting

Loss on a batch is ultimately anchored to packaging: the source of truth is how much beer actually made it into packages versus how much wort was produced. Each batch's production baseline is the knockout (wort) volume allocated from its brew logs, adjusted for volume blended into or out of the batch — a deliberate product choice that makes this a total brewhouse-to-package accountability number, so normal fermentation shrinkage (trub, yeast, CO2 blow-off, dry-hop absorption) lands inside "loss" rather than being tracked as a separate yield figure. A batch started by a cellar transfer (part of one batch becoming another beer) has no knockout of its own. Its production baseline is the volume transferred in, and the source batch's baseline drops by the same volume. Its cost follows the beer: the barrels transferred in carry the source batch's cost per barrel, and the batch's own additions are spread over those barrels. The split itself does not change the source batch's cost per barrel. The split batch takes the source's cost per barrel as it stands when the split batch is packaged, so an addition to the source before then is shared. Along the way, staff can attribute portions of that loss as it happens: transferring less than a vessel held prompts a loss entry, packaging fewer units than planned prompts one, and samples, taproom pours, and destroyed beer are recorded as their own removal types. When a batch is completed, the system reconciles the whole identity — production baseline minus frozen packaged movement volume minus everything already attributed — and automatically records any meaningful remainder (at least 0.05 bbl or 0.5% of the baseline, whichever is larger) as one nonphysical generic-loss row. `batches.completion_adjustment_id` is its immutable system origin; display copy may call it “Completion Reconciliation,” but code never parses a note. Admin or Sales may allocate that root in exact partial amounts to samples, direct cellar Taproom removals, or destruction. Every allocation keeps the source and adds an equal positive loss reversal and negative replacement, so the all-class volume remains unchanged and the signed correction belongs to its actual posting period. Direct cellar Taproom volume freezes the system Taproom channel tax treatment and files as a removal under that frozen treatment: taxpaid removal for consumption on premises for the default channel (#816). Reconciliation is refused while any of the batch's packaging runs is still open. Known limitation: keg fills recorded directly against a batch outside a packaging session are not yet counted as packaged volume.

An emptied tank awaiting packaging counts retains its balance on the original stay, not on the next occupant. Release records neither stock nor loss. Reconcile before completing the batch or filing a period ending on or after release. A later package discovery offsets only the explicitly reviewed, unallocated loss. Count its stock on the packaging day and its loss recovery on the original loss day. Do not draw or charge twice for liquid already included in a prior draw.

A mistaken pending release can be undone only before reuse. With no packages a confirmed full loss posts on the empty date. If verified counts exceed a pending balance, explicitly confirm the exact measurement increase, even for a fractional rounding difference. Post it with the packages on the original stay, never against an existing loss.

## TTB & compliance

The Brewer's Report of Operations (TTB F 5130.9) is a monthly balance per tax class
(cellar / kegs / bottles-cans): beginning + produced/received = available; available −
removals = ending. Rules that v1 got wrong at least once:

- **Taproom sales are taxpaid removals** — same bucket as domestic sales, never samples.
- Samples, donations, festival pours, destructions and losses are distinct removal types
  with distinct tax treatment; classify at the ledger, not at report time.
- All report volumes are barrels at exactly 31 US gallons, regardless of display units.
- A removal belongs to the month the beer *left* (shipment/fulfilment date), not the
  month it was ordered or allocated. Beginning/ending inventory key on the same date, so
  a filed month is never rewritten by a later fulfilment. Store the filed snapshot
  (`report_filings`).
- Production into finished goods belongs to the Packaged-on month; packaging cannot
  be dated into a filed month or after today.
- The first filing locks the ordinary books-opened date. An admin correction
  records the old/new basis, actor, time and reason permanently, and flags every
  filed period whose report figures change or whose start the new basis
  invalidates. Filed snapshots remain unchanged; amended filings happen outside MGR.
- Beer produced is the knockout volume of each current brew turn, on Brewed on. A batch
  started by transfer produces nothing. Count overage and shortage are finished-goods
  adjustments, on the day the ledger counts them.
- Zero cells print as `0.00`, never blank.
- The cellar column is the one identity exemption: beer leaves the cellar by being
  packaged, which is not a removal; its balance is carried on the beer-in-process line.
  Every packaged class — including ones added later — is checked, so an unhandled class
  fails loudly rather than being quietly excused.
- Packaged volume is never a cellar removal, and cellar removals (losses, samples, pours
  taken straight from a tank) are never a packaged removal; the two partition the beer.
  Inter-vessel transfers and blends are removals in neither.
- Sanity check: once a batch's whole baseline is accounted for, its removals summed across
  all tax classes equal that baseline exactly once.
- A "Total" column mixing cellar and packaged classes does not foot by exactly the cellar
  removals; if one is shown, label the scope per line rather than dropping real removals.
- Cross-state wholesale: destination-state registration; OH and WI require the shipping
  brewery to remit excise. Every removal therefore records channel + destination state.
  An export removal outside the US records its destination country instead of a state.

## Yeast & water chemistry assumptions

**UI scope:** yeast culture (pitch/harvest/brink/viability) and water chemistry / mash pH
estimators are not in the UI until a later slice. Brew day may consume yeast as a
material lot; generation is not drawn as a culture ledger. The rules below are domain
reference for that later slice, not missing screens (UI plan rev 3 §8).

Yeast health is modeled as a daily decay: liquid yeast loses roughly 2% of its viability per day, while dry yeast — which is packaged to survive longer — loses only about 0.5% per day. A fresh liquid yeast pack is assumed to contain about 100 billion cells; a dry yeast packet, about 200 billion. Pitching-rate guidance (how much yeast to add per batch) follows standard brewing targets: ales need less yeast per gallon than lagers, and very high-gravity beers need a rate in between. Yeast can be reused ("repitched") across multiple batches, but strains degrade with each generation — most strains are recommended for replacement after about 8 generations, hardier lager strains after about 10, delicate Belgian strains after about 6, and highly stable Brettanomyces cultures after as many as 12. Water chemistry calculations model how brewing salts (gypsum, calcium chloride, Epsom salt, baking soda, chalk, table salt, magnesium chloride) shift a water profile's mineral content, and estimate the resulting mash pH from that mineral balance plus the color/roast level of the grain bill — darker grains naturally push pH lower. These are simplified estimation models meant to guide recipe formulation, not to replace a lab water report or a calibrated pH meter reading during an actual brew day.


### Batch completion in-tank acknowledgement

Completion previews name the current barrels in every open tank. When their total reaches max(0.05 bbl, 0.5% of the batch baseline), the preview sets `inTankRequiresConfirmation`. Completion then refuses unless `confirmInTankBbl` equals the previewed `inTankBbl`. The acknowledgement names the beer and tanks being written off as loss. If tank volume changes after review, completion refuses with the new figures; review and confirm again. Below-threshold residue needs no acknowledgement. Existing loss reconciliation and eight-decimal precision remain unchanged. Unknown-outcome retries keep the exact acknowledgement and request; this does not add reopening or undo.

### Blended lot trace membership

Lot trace lists batches reachable through recorded incoming transfers before packaging. At each upstream step, only transfers that preceded that tank's outgoing leg qualify. Returning through a tank at an earlier time is valid; identical occupancy, transfer and cutoff states are visited only once. The trace shows original transfer quantities, not percentages or estimated component shares. The forward batch-to-lot recall uses the same membership rule. Material-lot recall follows effective consumption from all current brew-turn records, cellar additions and packaging runs. Exact compensated consumption is excluded. Upstream ingredients must precede the transfer that carried their batch onward; later additions cannot affect an earlier packaged lot. Ingredient quantities are recorded usage, not proportional blend attribution.
