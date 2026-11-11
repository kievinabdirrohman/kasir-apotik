# Testing changelog

- Added coverage that the POS medicine catalog omits relational price details and selected-item detail returns its unit pricing data.
- Added a 10,000-item POS search P95 check and a volume integration fixture with 10,000 medicines and 100,000 stock movements.
- Audited user removal now preserves inventory actors by deactivating the account and revoking sessions; the inventory API suite covers the behavior.
- Inventory race coverage now holds a separate SQLite write lock through the bounded busy timeout, then retries the same operation ID after release.
- Added a date-scoped report snapshot endpoint tested against a committed sale and its linked stock movement, including invalid date rejection.
- Finance regression coverage verifies lifetime sales/HPP aggregation, date/type/search filtering before cash-flow pagination, server-owned recorder identity, and snapshots that omit stock history when not requested.
- Medicine detail hydration now has a 100-item batch regression capped at seven SQL statements; Stock In and selected-medication flows load details only on demand.
- Customer and doctor histories now request filtered server pages; calculator auto-fill reads aggregate transaction totals without preloading transaction rows. Inventory tests verify those filters, prescription aggregates, and cancellation metric reversal.
- Retired unbounded transaction, stock-history, and cash-flow reads; added migration/index assertions for customer, doctor, and medicine transaction filters.
- Updated the multi-unit historical snapshot regression to read through the paginated transaction API.
- Optional history indexes are skipped safely when a supported legacy partial schema lacks those filter columns; complete schemas still install and assert them.
- Added a child-process crash test that exits inside an uncommitted inventory transaction and after commit but before the HTTP response, then restarts and verifies rollback/idempotent recovery.

## 2026-11-11

- Added `scripts/inventory-operations.test.ts` for two-connection SQLite races,
  same-ID replay/conflict, stale revisions, atomic bulk rollback, journal failure,
  competing sales, duplicate cancellation, role checks, safe legacy import, and
  paginated reads.
- The receipt replay fixture now contains duplicate medicine lines and confirms the full quantity is applied once while each submitted movement is retained.
- Inventory concurrency coverage now also runs a purchase and a sale against the same stock at the same time and checks the net result.
- Added `scripts/api-idempotency.test.ts` for retry recovery, changed-payload
  protection, and isolation of pending requests between logged-in users.
- Updated the multi-unit regression test for authenticated inventory operations,
  server transaction numbering, and locked unit conversions.
- Extended the storage self-test to copy an open database with pending WAL writes
  through SQLite's backup API and verify all inventory/authentication tables.
- Fixed migration handling exercised by the existing partial legacy schema test;
  missing-table indexes/triggers no longer abort an additive migration.
- Replaced finance lifetime history loads with SQLite aggregates, added server-paged cash-flow/detail reads, and scoped report/PDF reads to one consistent date-range snapshot.
