# Optional New York template

This three-day itinerary features public places in New York City. It uses fictional amounts to illustrate planned costs. The amounts do not reflect current prices or confirm admission, hours, or table reservations.

| Day | Suggested route | Sample total |
| --- | --- | ---: |
| 1 | Grand Central, lunch, Bryant Park, and SUMMIT | USD 92 |
| 2 | Brooklyn Bridge, DUMBO, Pebble Beach, and dinner | USD 38 |
| 3 | The Met, lunch, and Central Park | USD 52 |

The sample items total USD 182. This excludes all other trip expenses.

## How to use the sample file

1. In **My trips**, choose **Open template** and select [template.json](template.json).
   To package the sample for one-click access, run `npm run build -- --with-example`
   and open the example from **My trips**. The preview leaves your trips unchanged.
2. Review each day's activities, meals and estimates. Choose **Use this template**.
3. Enter your trip name and start date. Optionally enter a city and traveler names
   separated by commas. Choose **Create trip** to save your own three-day copy.
4. Check actual addresses, opening hours, admission and prices before traveling.
   The template lists areas. Add precise locations before using directions.

The new trip has fresh IDs and no payments, completed visits or private notes.
The copy retains the stop order and meal labels. Editing or deleting it leaves
the JSON and other trips unchanged.

To preview a different city, select a file using the same version 1 format.
The `offset` field counts days from zero. Each stop has a `kind` of `visit` or
`meal`, a public name and a nonnegative integer `estimateMinor` in the selected
currency's minor units. Keep the file free of personal details and confirmations.
All examples are optional.
