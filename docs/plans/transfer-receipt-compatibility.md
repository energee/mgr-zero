# Stock-transfer empty-keg receipts

Empty-keg receipt notes keep `transfer <UUID>` at rest. The production app uses
that exact key when reading a received transfer, including after an app rollback.
Full-keg shell events keep their separate `full kegs TRF-…` notes.

The current app reads both the UUID key and the temporary `empty kegs TRF-…`
form. Keg event history resolves UUID keys to transfer numbers through the
caller's tenant-scoped reads. An unavailable document shows **Stock transfer**;
its internal ID is never used as the label.

Migration `20270102040100` restores the writer and repairs numbered empty-keg
receipt pairs. It matches the brewery, receipt timestamp, line pool and size,
source and destination bins, and paired quantity. It changes no ledger count,
identity or date. Similar custom notes and full-keg events are not repaired.

The release cutover must drain old traffic through the immutable migration
windows before admitting requests again. Replacing a function cannot recall an
already-running body that writes numbered notes after the repair snapshot.
Legacy UUID-key receipts committed after that snapshot need no repair.
