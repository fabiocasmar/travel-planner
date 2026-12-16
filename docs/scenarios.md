# Comparing scenarios and choosing a trip

Open an idea or trip and choose **Compare scenarios**. Start with **New scenario**
or choose **Use saved destination** to prefill a form from the
[shortlist](shortlist.md). Only saved candidates meeting the current strict rules
are available. Check the party, travel window and price before saving. A suggestion
is still an estimate. Once saved, each scenario has its own assumptions. Review any
new route against your requirements when you change it.

## Dates, stops and cost assumptions

Leave the start date blank for relative days. Enter a day count and an optional
window, pace and total travel time. Add stops in day order. Enter the mode between
consecutive stops on the same day. Use **Move earlier** and **Move later** to adjust
their order. **Duplicate** creates an independent copy. Archiving hides an option
from the comparison until you restore it.

- Enter costs for the entire group in the scenario currency. Include all stops and
  transfers. Use zero for a known free item. Leave an unknown amount blank.
- Use either the five separate estimates or a single package total covering all
  five. A package keeps the missing breakdown visible. Enter the buffer separately.
- The remaining amount equals the spending ceiling less the total and buffer.
  Incomplete itemized estimates show a known subtotal with unknown remaining funds.
  A zero buffer means you have chosen no reserve.
- Differences are marked on each card. Cost ranking requires two or more complete
  totals and equal group sizes. It compares total costs including the buffer.
  Currency differences require a traveler-supplied rate and date for every foreign
  amount. The target is the trip currency, falling back to the first active
  scenario's currency if the trip has none. Scenarios already in the same currency
  are compared directly.
- Give the target value of one source currency unit, for example 1.20 USD per EUR.
  The calculation converts once at the total using exact decimal arithmetic and
  rounds to the nearest target minor unit, with ties rounded up. No live rates are
  retrieved. The buffer and remaining amount shown on each card use its own currency.

## Promotion and storage

**Promote** opens a review. **Create independent trip** inserts a fresh trip with
the chosen dates or relative days, generic traveler names, stops and forecast.
Category estimates go on day one until you refine the allocation. Stops or transfers
covered by an estimate have zero incremental cost. Reduce the group estimate if
you enter a separate price for a covered item. Unpriced categories stay unknown.
Payments, guarantees, provider references, access grants and traveler identities
are never copied. Assigning dates later carries the open estimates and buffer forward.

The scenario collection is private to the browser. The original trip backup excludes
the comparison. A promoted trip has its own normal backup with its selected scenario
and revision IDs. Deleting the original removes its scenarios and leaves independent
trips intact. Clearing browser storage removes local comparisons.

## Integration contract

- [Scenario records](../src/domain/scenarios.mjs) contain a stable `scenarioId`, a new
  `revisionId` per edit, `startDate`, `days`, `people`, `currency`, ordered `stops`,
  and integer minor-unit estimates. In particular `costs.flights` and
  `costs.accommodation` are nullable group totals. An all-in `packageMinor` is
  mutually exclusive with category prices. Recheck the scenario revision and
  require a traveler decision before applying any new quote.
- [Local storage](../src/storage/scenarios.mjs) checks the parent trip revision and
  collection revision in one transaction. Shortlist-based creates also check the
  source shortlist revision. Stale saves fail and the editor keeps the current form.
- Promotion atomically records the collection's `selected` pair and creates the
  independent trip. Its `selectedScenario` holds the same `scenarioId` and
  `revisionId`. These identify the source snapshot. The active route continues
  using `currentVersionId`, `routeRevision` and separate `factsRevision`. Editing
  the original option after promotion leaves that selection intact. Synchronization
  across devices requires a separate adapter.
