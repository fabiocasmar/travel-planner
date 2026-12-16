# Manual receipt reconciliation

On a dated day with a trip currency, open **Expenses** and choose **Enter receipt**.
Enter the amount before tip, tip, receipt currency and actual payment date. Pick
the payer and the budget to charge. Use **Edit expense** after posting to change
the budget split, category, beneficiaries or links.

- **Pending authorization** records a hold after review. It appears separately
  and stays outside the ledger balances and paid forecast. **Release hold**
  removes only the local record. It cannot release a hold at a bank.
- **Finalize charge** on a hold opens the same item. Check the posted amount,
  tip, date and rate. Approval creates one expense using the hold's reserved ID.
- **Reconcile charge** on a posted expense replaces its amount and payment date.
  Its ID, payer, beneficiaries, repayment choice, category, deposit and reservation
  links stay intact. Enter only the payment being corrected, excluding earlier
  deposits. Corrections that invalidate an existing refund are rejected.
- **Review charge** previews the conversion and budget shares. When the total
  changes, shares keep their proportions. Leftover minor units go to the largest
  remainders in the original order for ties. Cancel to discard the preview.
  Approval only changes the local record. It never sends a payment.

A similar hold or equal amount triggers a review note. Two real purchases may
have the same price. The planner identifies each approval by a separate ID,
so retrying it cannot add a second charge.

## Conversion and privacy

Use the trip currency value of **one** unit of the receipt currency and the date
the rate applied. For example, with USD as the trip currency, 10.00 EUR plus a
1.50 EUR tip at 1.125 becomes 12.94 USD. The calculation adds the tip first,
converts the full total using integer arithmetic, then rounds once to the nearest
minor unit with ties up. Enter positive decimal rates with up to 12 fractional
digits. The app never fetches rates.

**Receipt history** shows previous approved conversions. Typed details and
pending holds are included in private local backups. Shared trip migration strips
them and keeps only the posted expense in the trip currency. The forecast export
contains aggregate amounts. No file IDs, receipt images or image extraction are
part of this workflow.
