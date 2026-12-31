# Brewing domain rules

Product rules, first lifted from MGR v1 (2026-08-31). When one changes, change it here first.

## Units & conversions

- **Volume** is stored in barrels: 1 bbl = 31 US gallons ≈ 117.35 L ≈ 1.17 hL. TTB reports stay in barrels.
- **Temperature** is stored in °F.
- **Gravity** is stored in degrees Plato. Specific gravity ("1.0xx") is a display and typing choice, converted by formula.
- **Materials** are stored in each material's own base unit (`lb`, `kg`, `oz`, `g`, `each`, `l`, `gal`, `ml`).

Volume display (`formatVolume`, labeled **Volume**): one barrel or more stays in bbl, and common keg fractions use a glyph. A smaller exact total uses whole gallons, then whole fluid ounces. Ounces describe a container, so they are used only below a gallon. A volume with no clean conversion stays in bbl. Something that is not a number reads as a dash.

An atomic format owns a typed volume (oz, gal or bbl); a composed format derives it. A SKU only joins a brand to a format. Different volume or packaging needs a different format, not a SKU override. A beer's own printed label is the one exception (below).

## Pending brew ingredients

A brew turn with unknown ingredient use counts toward knockout and can receive readings. It is not a zero-ingredient turn. Only a confirmed revision consumes stock. Until then, a material the turn's brew day planned cannot be counted, or its use would come out twice. A pending turn keeps the batch's liquid cost unknown, even if other turns have costs. Reconciliation does not reprice packages already closed.

## BOM & packaging

- A container's volume is recorded for one can or one bottle, never for a case. A format's total is that volume times its unit count. A keg carries its barrel volume directly.
- Every packaged format has a bill of materials: the quantity of each component for one package.
- A can format also takes one per-beer label row: the beer's own label item (`brands.label_material_id`), one label per can. A label is priced per label and read per 1,000, as the label vendor quotes it. A label order names each line from the beer as it is called now, its alias first and its name in brackets, never from the label item's stored name.
- Planned needs multiply planned outputs by each BOM line. Counted materials round up per output before they are added together.
- At close, the operator confirms used, lost and unused quantities at explicit source bins and tracked lots. Used and lost each create a negative material movement. Unused is an observation only. Counted actuals are whole units; measured actuals use the base unit with at most four decimals.
- From start to close, a material the run's planned packages use cannot be counted, or its use would come out twice.
- First-expiring stock is suggested. A confirmed source is never silently changed.
- The run record freezes the reviewed BOM and material facts.
- Materials are consumed by the run, never by a batch. Beer left in the tank after a run or a partial transfer is not a material loss. It stays on that tank stay until it is packaged, transferred, recorded as a loss, or written off when the batch is completed.

Each packaging close must conserve its own draw. Frozen finished volume cannot exceed recorded barrels drawn by more than 0.0005 bbl (half the stored tank and draw precision). A draw must be nonnegative and finite, and is rounded to three decimals before comparison and storage. Tank availability uses the same tolerance. The batch-total balance treats a shortfall of up to 0.0001 bbl as format rounding and returns zero residual; a larger shortfall is refused. Baseline and packaged volume keep full precision, and rounding creates no gain or loss. The raw input stays in the request identity, and a completed request replays before any new validation. A failed close commits nothing: no lot, output, material use or request claim.

## Loss accounting

Loss on a batch is ultimately anchored to packaging: the source of truth is how much beer actually made it into packages versus how much wort was produced. Each batch's production baseline is the knockout (wort) volume allocated from its brew logs, adjusted for volume blended into or out of the batch — a deliberate product choice that makes this a total brewhouse-to-package accountability number, so normal fermentation shrinkage (trub, yeast, CO2 blow-off, dry-hop absorption) lands inside "loss" rather than being tracked as a separate yield figure. A batch started by a cellar transfer (part of one batch becoming another beer) has no knockout of its own. Its production baseline is the volume transferred in, and the source batch's baseline drops by the same volume. Its cost follows the beer: the barrels transferred in carry the source batch's cost per barrel, and the batch's own additions are spread over those barrels. The split itself does not change the source batch's cost per barrel. The split batch takes the source's cost per barrel as it stands when the split batch is packaged, so an addition to the source before then is shared. Along the way, staff can attribute portions of that loss as it happens: transferring less than a vessel held prompts a loss entry, packaging fewer units than planned prompts one, and samples, taproom pours, and destroyed beer are recorded as their own removal types. When a batch is completed, the system reconciles the whole identity — production baseline minus frozen packaged movement volume minus everything already attributed — and automatically records any meaningful remainder (at least 0.05 bbl or 0.5% of the baseline, whichever is larger) as one nonphysical generic-loss row. `batches.completion_adjustment_id` is its immutable system origin; display copy may call it “Completion Reconciliation,” but code never parses a note. Admin or Sales may allocate that root in exact partial amounts to samples, direct cellar Taproom removals, or destruction. Every allocation keeps the source and adds an equal positive loss reversal and negative replacement, so the all-class volume remains unchanged. The signed correction counts on the root loss's day. Once a report is filed for a period ending on or after that day, it counts on the day it is recorded. Direct cellar Taproom volume freezes the system Taproom channel tax treatment and files as a removal under that frozen treatment: taxpaid removal for consumption on premises for the default channel (#816). Reconciliation is refused while any of the batch's packaging runs is still open. Known limitation: keg fills recorded directly against a batch outside a packaging session are not yet counted as packaged volume.

The same allocation applies to every generic loss, not only the completion root: a cellar transfer's loss and a tank's remaining beer too.

An emptied tank awaiting packaging counts retains its balance on the original stay, not on the next occupant. Release records neither stock nor loss. Reconcile before completing the batch or filing a period ending on or after release. A later package discovery offsets only the explicitly reviewed, unallocated loss. Count its stock on the packaging day and its loss recovery on the original loss day. Do not draw or charge twice for liquid already included in a prior draw.

A mistaken pending release can be undone only before reuse. With no packages, a confirmed full loss posts on the empty date. If verified counts exceed a pending balance, confirm the exact measurement increase, even for a fractional rounding difference. Post it with the packages on the original stay, never against an existing loss.

### Batch completion in-tank acknowledgement

A completion preview names the barrels in every open tank. When they reach max(0.05 bbl, 0.5% of the batch baseline), completion refuses unless `confirmInTankBbl` equals the previewed `inTankBbl`. The acknowledgement names the beer and tanks being written off as loss. If tank volume changes after review, completion refuses with the new figures. Smaller residue needs no acknowledgement. A retry keeps the exact acknowledgement and request. Completion has no reopen or undo.

### Blended lot trace membership

Lot trace lists the batches reachable through recorded transfers before packaging. At each upstream step, only transfers that came before that tank's outgoing leg qualify. Returning through a tank at an earlier time is valid. The trace shows original transfer quantities, never percentages or estimated shares. The forward batch-to-lot recall uses the same rule.

Material-lot recall follows effective consumption from current brew-turn records, cellar additions and packaging runs. Exactly compensated consumption is excluded. An upstream ingredient must come before the transfer that carried its batch onward, so a later addition cannot affect an earlier lot. Quantities are recorded usage, not a proportional blend share.

## TTB & compliance

The Brewer's Report of Operations (TTB F 5130.9) is a monthly balance per tax class (cellar, kegs, bottles and cans): beginning + produced or received = available; available − removals = ending. MGR reports a month, a quarter or a year. Rules that v1 got wrong at least once:

- **Taproom sales are taxpaid removals**, in the same bucket as domestic sales, never samples.
- Samples, donations, festival pours, destructions and losses are distinct removal types
  with distinct tax treatment. Classify at the ledger, not at report time.
- MGR has no donation type. Record donated beer as a $0 order on a taxable **Donations** sale
  channel, so it counts as a taxpaid removal (owner, 2026-12-26). Whoever files the TTB report
  must confirm this treatment before the first one is recorded.
- All report volumes are barrels at exactly 31 US gallons, whatever the display unit.
- A removal belongs to the month the beer *left*, not the month it was ordered or allocated. Beginning and ending inventory key on the same date, so a later fulfilment never rewrites a filed month. Store the filed snapshot (`report_filings`).
- Production into finished goods belongs to the Packaged-on month. Packaging cannot be dated into a filed month or after today.
- The first filing locks the ordinary books-opened date. An admin correction permanently records the old and new basis, actor, time and reason. It flags every filed period whose figures change or whose start the new basis invalidates. Filed snapshots stay unchanged; amended filings happen outside MGR.
- Beer produced is the knockout volume of each current brew turn, on Brewed on. A batch started by transfer produces nothing. Count overage and shortage are finished-goods adjustments, on the day the ledger counts them. Opening stock entered is the period's opening balances: they are in In, but are neither produced nor received.
- Zero cells print as `0.00`, never blank.
- The cellar column is the one identity exemption. Beer leaves the cellar by being packaged, which is not a removal; its balance is carried on the beer-in-process line. Every packaged class, including one added later, is checked, so an unhandled class fails loudly.
- Packaged volume is never a cellar removal, and a cellar removal (loss, sample, or a pour straight from a tank) is never a packaged removal. The two partition the beer. Transfers between vessels and blends are removals in neither.
- Sanity check: once a batch's whole baseline is accounted for, its removals across all tax classes equal that baseline exactly once.
- A "Total" column that mixes cellar and packaged classes does not foot, by exactly the cellar removals. If one is shown, label the scope per line rather than dropping real removals.
- Cross-state wholesale needs destination-state registration. OH and WI require the shipping brewery to remit excise. Every removal therefore records channel and destination state. An export removal outside the US records its destination country instead.

## Yeast & water chemistry assumptions

**Not built:** yeast culture tracking (pitch, harvest, brink, viability) and mash pH estimates (`docs/plans/recipe-mash-ph.md`). **Built but hidden:** salt suggestions and the ion read-out, because no material says which salt it is (`2026-09-14-water-salt-suggestions-design.md`). Recipes hold water profiles, water additions and a target mash pH. A brew consumes yeast as a material lot. The rules below are reference for that later work.

- Liquid yeast loses about 2% of its viability per day; dry yeast about 0.5%.
- A fresh liquid pack holds about 100 billion cells; a dry packet about 200 billion.
- Ales need less yeast per gallon than lagers. Very high-gravity beers need a rate in between.
- Replace a repitched strain after about 8 generations. Hardier lager strains last about 10, delicate Belgian strains about 6, and Brettanomyces up to 12.
- Brewing salts (gypsum, calcium chloride, Epsom salt, baking soda, chalk, table salt, magnesium chloride) shift the water's minerals. Mash pH is estimated from that balance and the grain bill's color; darker grain lowers it.
- These estimates guide a recipe. They do not replace a lab water report or a calibrated pH meter.
