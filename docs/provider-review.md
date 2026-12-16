# Review a pasted confirmation

On a dated day, select an activity without a reservation and set the trip currency.
Open **Reservations → Paste confirmation**. Paste only the relevant lines.
Omit personal contact details, credentials, confirmation codes and links.

The planner reads one English label and value per line, separated by a colon.

| Labels | Accepted values |
| --- | --- |
| Date, Time, Time zone | A date matching the selected day in YYYY-MM-DD, a local HH:MM time and a named zone such as UTC or Europe/Paris |
| Attendees | Comma-separated traveler names that each match one person in this trip |
| Total, Deposit, Potential penalty | Decimal amounts in the trip currency. Include its three-letter code with each amount or supply a Currency line. |
| Cancellation deadline | Optional local YYYY-MM-DD HH:MM in the same zone |
| Status | If supplied, only Confirmed is accepted |

The original text stays in the editor until extraction or dismissal. The planner
does not store the source message. Unknown labels and links are ignored.
Ambiguous fields stay blank. Check every value against the provider, including
any missing penalty. Enter zero only when verified.

## Link payments already recorded

Choose the matching **Activity**. Under **Existing payments**, check the
description, date and amount of each expense before selecting it. A deposit
and its recorded balance appear together. Payments already linked to the
activity count automatically. Payments for other items stay unavailable. The
planner ignores payment IDs and paid amounts in pasted text.

Review **Paid**, **Due**, attendees and the potential penalty before approving.
Changing the activity clears new selections. Changing any detail clears approval.
Saving replaces the activity estimate with the confirmed cost in the forecast.
Only the unpaid balance remains committed. Expenses and splits stay unchanged.
If a payment is missing, record it in **Expenses** and link it when editing
the reservation.

## Reminders and cancellation

Reminders default to off. An enabled deadline appears in the open trip under
the first selected attendee. Change the owner under **Prepare for departure**.
Turn off a single reminder or use **Turn off all reservation reminders**.
Other checklist tasks are unaffected. Nothing runs in the background.

**Plan to cancel** records an intention on this device. It leaves the
reservation confirmed, the cost committed and the deadline in place. The
intention is omitted from backups and new shared copies. Contact the provider
separately. Only after checking the result, use **Edit reservation** to record
the status and any actual fee. A local edit cannot establish that the provider
performed an action. Refunds must be recorded separately when received.

## Connector feasibility

These are design options. No external provider is connected or approved.

| Option | Minimum permission and revocation | Cost and limits to verify |
| --- | --- | --- |
| Current manual paste | No mailbox, account or notification permission. Dismiss to discard the draft. | No provider request. Up to 16,384 characters. No attachments, currency conversion or automatic status updates. |
| User-selected email or calendar item | Request read access only to the item the traveler explicitly selects. Keep manual paste if a service requires broader access. Revoke tokens and erase cached source data on disconnect. | Check provider review requirements, scope availability, quotas, token handling and hosting costs. Formats, languages and forwarded messages vary. |
| Direct reservation lookup | Require a supported read-only scope for a single provider account. Bind access to the selected traveler and trip. Recheck access for every lookup and revoke on disconnect. | Confirm partner eligibility, per-request pricing, rate limits and support for deposits, refunds and local deadlines. |
| Device notifications | Request permission separately for the chosen device. Cancel scheduled deliveries on opt-out, sign-out or cancellation. | Check platform support, delivery delays, timezone changes and relay costs. Never include provider codes or document details. |

Any future external booking, payment or cancellation would need a separate
permission and an explicit review of the exact action and charge. Record only
a verified outcome. Never infer success after a timeout or retry a purchase
without checking its status.
