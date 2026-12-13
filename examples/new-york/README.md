# Optional New York template

This three-day itinerary features public places in New York City. It illustrates the proposed design and uses fictional amounts to test calculations. The amounts do not reflect current prices or confirm admission, hours, or table reservations.

| Day | Suggested route | Sample total |
| --- | --- | ---: |
| 1 | Grand Central, lunch, Bryant Park, and SUMMIT | USD 92 |
| 2 | Brooklyn Bridge, DUMBO, Pebble Beach, and dinner | USD 38 |
| 3 | The Met, lunch, and Central Park | USD 52 |

The sample items total USD 182. This excludes all other trip expenses.

## How to use the sample file

The JSON illustrates the format proposed in T03. Template import is a planned feature. The offset field counts days starting at zero, and estimateMinor stores amounts in the currency’s minor units. When creating a copy, the user selects a start date and participants. The app assigns new IDs. All activities start as pending, and actual expenses start at zero.

To add another city, create a template with the same fields. The product acceptance test must pass even if the entire examples folder is removed.
