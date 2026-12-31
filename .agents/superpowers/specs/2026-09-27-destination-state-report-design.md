# Destination-state totals and export (#626)

Status: shipped. `private.destination_state_facts` feeds the state totals and the CSV export
in the monthly compliance report.

- Volume and money are separate facts with separate dates. A return does not create a
  refund. An invoice does not count the shipment's volume again.
- Volume is positive when beer leaves and negative when it comes back. Money is positive for
  invoiced beer and negative for a credit memo.
- Money covers beer lines only. Keg deposits and fees are left out.
- The state comes from the shipment's frozen sale movements, never today's ship-to address.
  A return takes the state of its original shipment. A compensation keeps the original
  classification.
- An invoice with no frozen state, or more than one, shows as **Unassigned** with a warning.
  MGR never guesses. Generic stock adjustments are also Unassigned.
- Several bins or lots on one shipment never multiply an invoice amount.
- A voided or deleted invoice counts as zero money and keeps its status in the export.
- Samples count. A cellar removal with a recorded state counts once.
- Sales outside the US, with their returns and credits, are left out.
- An unfiled report shows current invoice status. A filed report keeps its own facts and is
  never rebuilt. An older filing without these facts says the export was not captured.
- Totals add exact facts before rounding for display. The CSV carries exact BBL and whole
  cents, and escapes spreadsheet formulas.
