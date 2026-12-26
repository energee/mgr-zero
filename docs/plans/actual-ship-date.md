# Actual ship date: date a shipment the day it left

How to use it: **Ship an order after it left** in `content/docs/staff-guide.mdx`.

**Why:** orders are often entered days after the beer left. MGR dated the stock
removal and the invoice on the day of entry, so beer that left on December 31 and
was entered on January 2 became a next-year sale and a next-quarter removal.

## Decisions

- **One date.** `ship_order` takes `shippedOn`. The removal, the invoice made at
  shipping, its due date, the shipment, the order and the keg shells carry it.
- **Entry time stays.** Every `created_at` is still the moment it was recorded.
- **The form sends only a day someone picked.** An untouched form ships on the
  current day, even when the page was opened before midnight.
- **Refused days:** the future, before the books opened, on or before the end of a
  filed period, and any day since which the brewery did not hold the beer.
- **Stock is checked across the brewery, by lot.** A bin move is dated when it was
  entered, so one bin's past balance would refuse real shipments.

## Out of scope

- Taproom transfers: no invoice, so they keep the day they are completed.
- Changing the date after shipping.
- Dating delivery confirmations, samples, losses and other movements. A
  finished-goods count has since gained its own day
  (`20261224090000_count_date.sql`).
