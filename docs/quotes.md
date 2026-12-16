# Local flight and accommodation price checks

Choose **Compare scenarios**, then **Track prices** on one [scenario](scenarios.md).
Create a monitor for a specific flight and route or property. A target is optional.
Enter the full group total in the scenario currency, including taxes and mandatory
fees. Each distinct qualifying total generates one in-app threshold alert.

Use **Add quote** for manual entry or **Paste quote** for the structured format below.
Record the time checked and the offer's expiry in UTC. Enter the full travel window.
For undated scenarios, check the proposed dates yourself. The planner checks duration
and uses the first complete matching offer as the date reference. Leave missing text
or dates blank and unavailable prices empty. Zero is an explicit free offer.

The comparison requires the same service, dates, currency, party size, baggage or
room type, conditions and cancellation policy. It compares text exactly. Include
details such as flight number and cabin or room count in the identifying fields.
The first complete, unexpired match is the historical reference. A new offer must
still be valid when approved. Expired offers, mismatches, missing details and prices
excluding fees cannot update estimates. Start another monitor for different terms.

**Record failed check** retains the last successful timestamp. A fresh successful
check is required after a failure. **Pause** blocks new checks and approval until
you resume. **Delete monitor** removes its quotes and alerts while preserving any
previously approved estimate. History stays in this browser and is excluded from
trip backups and duplicated scenarios.

**Review estimate** shows the change to one category. **Approve estimate** checks
the latest quote, expiry, scenario revision and trip again in the same local write.
A package scenario needs separate category estimates before an individual price can
be applied. Approval leaves existing trips, payments and reservations unchanged.

## Example input

Paste one JSON object, with all fields present. Use integer minor units or `null`
for the price and an integer or `null` for group size. Use `included`, `excluded`
or `unknown` for taxes. Use an empty string for baggage on stays and room type on
flights. Replace these fictional values with your own observations.

```json
{
  "offer": "Morning nonstop service",
  "source": "Carrier fare sheet",
  "startDate": "2030-05-01",
  "endDate": "2030-05-03",
  "checkedAt": "2030-03-01T09:00:00.000Z",
  "expiresAt": "2030-03-02T09:00:00.000Z",
  "currency": "USD",
  "totalMinor": 32000,
  "people": 2,
  "baggage": "One cabin bag each",
  "roomType": "",
  "taxes": "included",
  "cancellation": "Nonrefundable",
  "conditions": "Economy"
}
```

This workflow uses manual observations only. Times and availability come from the
traveler. Sources are displayed as text. There are no provider connections,
scheduled requests, fees, purchases or background notifications.
