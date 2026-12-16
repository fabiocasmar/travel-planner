# Use a completed trip in a new brief

Open a draft and choose **Plan from a brief**. The default plan uses the current brief and any current trip preferences you explicitly include. The planner only lists past trips in this dialog after you choose **Choose past trips**. It never sends history to chat or an external service.

1. Select completed trips and the types of insight to include. All boxes start unchecked. The open trip cannot serve as its own source.
2. Choose **Preview history**. Inspect the exact summary. Only fields with supporting records appear. Change the selection and preview again if needed.
3. Choose **Use this summary**. Each suggestion explains the pattern it draws on. Leave unwanted suggestions unchecked. Changing the brief, answers or selected trip preferences clears all suggestion choices.
4. Choose **Suggest a plan** or **Revise plan** and check the assumptions. Select **Review in planner** to inspect the proposed itinerary. Choose **Approve changes** to save or **Decline** to return to the brief. Only the new trip receives the approved stops.
5. **Revoke history access** clears the choices and draft preview. Closing the brief ends access. The grant also expires after ten minutes. Changing or deleting a selected trip invalidates the review. Reopen the brief to start again. To reverse a previously saved itinerary change, use **Undo approved change**.

## How the local rules work

| Selected insight | Evidence and limits |
| --- | --- |
| Typical walking time | The median of positive estimated walking times between visits confirmed on their original day. Bands are under 10 minutes, 10 to under 25 minutes, and 25 minutes or more. These estimates cannot establish a traveler's ability or preferred pace. |
| Daily spending ranges | Net payments after refunds grouped by itinerary day and currency. Only days with positive recorded totals contribute. Bounds start at 0 and 25 major units, then double. The summary spans the lowest and highest occupied bands per currency. No exchange rate, budget, charge, meal price or payment is inferred. |
| Activity types | Simple English keyword rules count recognized art, history, food and nature themes among completed visits. The top recognized theme is a tentative interest. Visiting a place does not prove the traveler enjoyed it. |
| Unvisited places | This separate option reveals the names and cities of unconfirmed scheduled and postponed stops. Check these free-text labels before consenting. Recognizable contact, link and booking patterns are omitted. Each accepted place becomes a new flexible visit with unknown duration and price. It carries no completion, reservation, notes or payments. |

The first two choices disclose no titles, people, dates, addresses, record IDs or exact payments. The summary stays in memory in the open dialog. No history permission or inferred preference is saved to a profile, backup or chat grant.

Current directions take priority. The rules defer to selected pace, transport and activity preferences, explicit budget and meal inputs, and recognized wording in the brief. A skipped place in a different named city is omitted. Free text is interpreted with simple rules, so review the proposed stops and leave conflicting suggestions unchecked.

Run `node --test tests/history.test.mjs tests/browser/history.mjs` for the synthetic domain and offline Chromium checks.
