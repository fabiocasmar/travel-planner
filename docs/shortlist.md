# Comparing destinations locally

Open an idea or a trip and choose **Compare destinations**. A title is enough to begin.
**Add destination** accepts a name alone. Add a travel window to compare different
seasons in the same place. Missing prices and conditions stay unknown. A seasonal
description is general information. There is no live forecast or provider lookup.

## Set a brief and requirements

**Set criteria** saves a snapshot. Choose each trip preference to include, plus the
travel window or budget if useful. Available preferences are departure city, departure
airports, interests, accessibility, transport and pace. Enter missing context directly
in the brief or set it in **Trip preferences**. The snapshot remains available until
you change the criteria or delete the trip, even if the original preferences change.

Use the strict controls for requirements. Free text in the brief provides context and
is never interpreted as a rule by the local client.

- Exclude overnight transfers to require an explicit **No**.
- Require step-free access to require an explicit **Yes**.
- Stay within budget to require a known total at or below the selected ceiling
  in the same currency. The comparison uses integer minor units and never converts
  currencies. A zero price is a known value.
- Enter additional requirements when the preset checks do not cover them. Confirm
  each candidate meets them after reviewing the source. Editing criteria resets
  these confirmations.

A strict rule also requires a public HTTPS source, the date checked and a traveler
review. Unknown or conflicting answers prevent saving. A previously saved candidate
that fails updated rules is labeled as excluded. **Edit destination** allows corrections
and a fresh review. Source links appear as plain text. The client checks their format
and relies on the traveler to verify what each page says. Use a page without sign-in
details, query parameters or a fragment. Treat prices and restrictions as unconfirmed
until you have checked them. Review again before making any travel decision.

## Optional structured suggestions

After setting criteria, **Review request** displays the exact JSON you can copy to
an assistant of your choice. Check free text for personal details before sharing.
The request includes its own random ID, the brief, strict rules and selected context.
The planner never sends anything automatically. It has no built-in catalog of offers.
You can skip this step and add all options by hand.

**Import suggestions** accepts a JSON response for the current request. Replace the
sample ID with the exact request ID. These examples are fictional.

```json
{
  "schemaVersion": 1,
  "kind": "destination-options",
  "requestId": "replace-with-current-request-id",
  "candidates": [
    {
      "destination": "Harbor",
      "window": "Late spring",
      "transport": "Rail",
      "overnight": "no",
      "stepFree": "unknown",
      "tradeoff": "Shorter journey with a transfer",
      "currency": "EUR",
      "estimateMinor": 85000
    },
    {
      "destination": "Hillside",
      "window": "Early autumn",
      "interests": "Walking",
      "tradeoff": "More trails with limited evening service"
    }
  ]
}
```

Each response can add 1–20 candidates. Each destination and window pair must be
unique within the trip. A destination name is required. Optional text fields are
`window`, `departure`, `interests`, `accessibility`, `transport`, `pace`, `tradeoff`,
`seasonal`, `restrictions`, `source` and `checkedOn` (YYYY-MM-DD). Use `yes`, `no`
or `unknown` for `overnight` and `stepFree`. Supply `currency` with `estimateMinor`
for an estimated total. Omit uncertain details. Unknown fields, operations, review
flags and outdated request IDs reject the entire response. Each imported candidate
starts unconfirmed and requires an explicit **Save candidate** decision.

## Storage and scenario input

The shortlist holds up to 200 options, including dismissed entries. **Dismiss**
keeps an option available through **Reconsider**. This private shortlist is excluded
from trip backups, copies, proposals, forecasts and the expense ledger. Clearing
browser storage loses the shortlist. Deleting a trip removes its shortlist atomically.
A write checks both the trip revision and the separate shortlist revision in the
same IndexedDB transaction. If another tab has changed either, reopen the comparison
or trip to read the latest state.

Scenario code can use `savedCandidates(await loadShortlist(trip.tripId, trip.revision))`
from [the domain module](../src/domain/shortlist.mjs) and
[the storage module](../src/storage/shortlist.mjs). This returns detached options
that are saved and still meet all strict rules. Preserve the `reviewed` flag and
treat `estimateMinor` as an optional estimate. No booking, payment or itinerary
operation is implied by saving an option.
