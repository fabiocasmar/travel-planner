> **Reconstructed history** · [Timeline and test instructions](REPLAY.md) · [View the product plan on main](https://github.com/fabiocasmar/travel-planner/tree/main)

# Travel Planner

Plan a trip to any destination, adjust your itinerary as you go, and keep track of your budget. The planner is designed for solo travelers, couples, families, and groups.

**Project status** · This repository contains the development plan and an interactive prototype of the start screen. The full application is still planned.

[View GitHub issues](https://github.com/fabiocasmar/travel-planner/issues) · [View milestones](https://github.com/fabiocasmar/travel-planner/milestones) · [Open the prototype file](docs/product-plan.html)

## Try the prototype

1. Download [product-plan.html](docs/product-plan.html) from GitHub and open it in your browser. It runs without a server, an account, or credentials.
2. Under **My trips**, select **Create my trip**. Enter a destination, your dates, the number of travelers, and the currency.
3. Add an activity and return to **My trips**. You can create more trips, switch days, and try different destinations.
4. To start with an example, select **View New York example** and then **Use this template**.

The prototype keeps your work in the current tab’s memory. Use sample data. Reloading the page clears your changes.

## First release requirements

- Let travelers create, edit, save, and restore their own trips even if the entire examples folder is removed.
- Keep the itinerary order, map stops, selected meal, and estimated costs in sync.
- Track who paid and whose budget covers each expense. Distinguish actual spending from planned spending.
- Let travelers view and copy the [optional three-day template](examples/new-york/README.md) with [fictional amounts](examples/new-york/template.json).

## Roadmap

The tasks below follow the suggested development order. The stable IDs T01 through T25 may differ from their GitHub issue numbers. Each task links to the live discussion and its original specification in this repository. Track progress in GitHub Issues.

Estimates are in working days for one person familiar with the project. They include verification and exclude waiting time, running a service for third parties, and optional integrations.

### [P0 · v0.1 · Local trip planner](https://github.com/fabiocasmar/travel-planner/milestone/1)

Create, edit, and save trips to any destination without accounts or a Firebase project. New York will be an optional template. **22–38 days.**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T01 · Extract a clean copy without traveler data](issues/T01.md) | [#1](https://github.com/fabiocasmar/travel-planner/issues/1) | — | 1–2 days |
| [T02 · Define a single source of truth and a reproducible public package](issues/T02.md) | [#2](https://github.com/fabiocasmar/travel-planner/issues/2) | [T01](https://github.com/fabiocasmar/travel-planner/issues/1) | 1–2 days |
| [T08 · Create, save, and restore trips to any destination](issues/T08.md) | [#3](https://github.com/fabiocasmar/travel-planner/issues/3) | [T02](https://github.com/fabiocasmar/travel-planner/issues/2) | 4–7 days |
| [T09 · Edit and move activities directly from a phone](issues/T09.md) | [#4](https://github.com/fabiocasmar/travel-planner/issues/4) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 3–5 days |
| [T12 · Track payments, budgets, and expense splits without double-counting](issues/T12.md) | [#5](https://github.com/fabiocasmar/travel-planner/issues/5) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 3–5 days |
| [T05 · Fix vehicle mode and incomplete links](issues/T05.md) | [#6](https://github.com/fabiocasmar/travel-planner/issues/6) | [T02](https://github.com/fabiocasmar/travel-planner/issues/2) | 1 day |
| [T10 · Build the map, meal plan, and route from the same itinerary](issues/T10.md) | [#7](https://github.com/fabiocasmar/travel-planner/issues/7) | [T05](https://github.com/fabiocasmar/travel-planner/issues/6), [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 3–5 days |
| [T03 · Offer a three-day New York example that users can copy](issues/T03.md) | [#8](https://github.com/fabiocasmar/travel-planner/issues/8) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 2–3 days |
| [T04 · Separate product tests from tests for the original trip](issues/T04.md) | [#9](https://github.com/fabiocasmar/travel-planner/issues/9) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 2–4 days |
| [T06 · Automate checks for every pull request](issues/T06.md) | [#10](https://github.com/fabiocasmar/travel-planner/issues/10) | [T03](https://github.com/fabiocasmar/travel-planner/issues/8), [T04](https://github.com/fabiocasmar/travel-planner/issues/9), [T05](https://github.com/fabiocasmar/travel-planner/issues/6) | 1–2 days |
| [T07 · Prepare the project overview, license, and first release](issues/T07.md) | [#11](https://github.com/fabiocasmar/travel-planner/issues/11) | [T01](https://github.com/fabiocasmar/travel-planner/issues/1), [T03](https://github.com/fabiocasmar/travel-planner/issues/8), [T06](https://github.com/fabiocasmar/travel-planner/issues/10) | 1–2 days |

### [P1 · v0.2 · On the road](https://github.com/fabiocasmar/travel-planner/milestone/2)

Manage reservations, plan around the weather, project expenses, and wrap up the trip. **10–16 days.**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T11 · Link reservations, cancellation policies, and payments](issues/T11.md) | [#12](https://github.com/fabiocasmar/travel-planner/issues/12) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T09](https://github.com/fabiocasmar/travel-planner/issues/4) | 2–3 days |
| [T13 · Show the current balance, forecast, and final totals separately](issues/T13.md) | [#13](https://github.com/fabiocasmar/travel-planner/issues/13) | [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T12](https://github.com/fabiocasmar/travel-planner/issues/5) | 2–4 days |
| [T14 · Tailor weather information, clothing advice, and pacing to each destination](issues/T14.md) | [#14](https://github.com/fabiocasmar/travel-planner/issues/14) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T10](https://github.com/fabiocasmar/travel-planner/issues/7) | 2–3 days |
| [T15 · Wrap up a trip and save unvisited places for later](issues/T15.md) | [#15](https://github.com/fabiocasmar/travel-planner/issues/15) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T13](https://github.com/fabiocasmar/travel-planner/issues/13) | 2–3 days |
| [T16 · Test the workflow with solo travelers, couples, and groups](issues/T16.md) | [#16](https://github.com/fabiocasmar/travel-planner/issues/16) | [T07](https://github.com/fabiocasmar/travel-planner/issues/11), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T14](https://github.com/fabiocasmar/travel-planner/issues/14), [T15](https://github.com/fabiocasmar/travel-planner/issues/15) | 2–3 days |

### [P2 · v0.3 · Private collaboration](https://github.com/fabiocasmar/travel-planner/milestone/3)

Invite travelers and sync changes using your own Firebase project. **13–22 days.**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T17 · Set up a dedicated Firebase project and trip-level permissions](issues/T17.md) | [#17](https://github.com/fabiocasmar/travel-planner/issues/17) | [T06](https://github.com/fabiocasmar/travel-planner/issues/10), [T08](https://github.com/fabiocasmar/travel-planner/issues/3) | 3–5 days |
| [T18 · Split the itinerary into documents and validate every write](issues/T18.md) | [#18](https://github.com/fabiocasmar/travel-planner/issues/18) | [T08](https://github.com/fabiocasmar/travel-planner/issues/3), [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T17](https://github.com/fabiocasmar/travel-planner/issues/17) | 3–5 days |
| [T19 · Keep itineraries in sync across two phones](issues/T19.md) | [#19](https://github.com/fabiocasmar/travel-planner/issues/19) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18) | 3–5 days |
| [T20 · Isolate documents and test data recovery](issues/T20.md) | [#20](https://github.com/fabiocasmar/travel-planner/issues/20) | [T15](https://github.com/fabiocasmar/travel-planner/issues/15), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18) | 2–4 days |
| [T21 · Test a private installation from scratch](issues/T21.md) | [#21](https://github.com/fabiocasmar/travel-planner/issues/21) | [T16](https://github.com/fabiocasmar/travel-planner/issues/16), [T17](https://github.com/fabiocasmar/travel-planner/issues/17), [T18](https://github.com/fabiocasmar/travel-planner/issues/18), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | 2–3 days |

### [P3 · Later · Optional enhancements](https://github.com/fabiocasmar/travel-planner/milestone/4)

Assess connectivity, receipt reconciliation, and trip assistance before building integrations. **To be assessed.**

| Task | GitHub | Dependencies | Effort |
| --- | --- | --- | --- |
| [T22 · Keep essential trip details available offline](issues/T22.md) | [#22](https://github.com/fabiocasmar/travel-planner/issues/22) | [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |
| [T23 · Reconcile receipts, tips, and charges in different currencies](issues/T23.md) | [#23](https://github.com/fabiocasmar/travel-planner/issues/23) | [T12](https://github.com/fabiocasmar/travel-planner/issues/5), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |
| [T24 · Let users review changes proposed in chat](issues/T24.md) | [#24](https://github.com/fabiocasmar/travel-planner/issues/24) | [T09](https://github.com/fabiocasmar/travel-planner/issues/4), [T10](https://github.com/fabiocasmar/travel-planner/issues/7), [T13](https://github.com/fabiocasmar/travel-planner/issues/13), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |
| [T25 · Explore reservation imports and reminders from travel providers](issues/T25.md) | [#25](https://github.com/fabiocasmar/travel-planner/issues/25) | [T11](https://github.com/fabiocasmar/travel-planner/issues/12), [T19](https://github.com/fabiocasmar/travel-planner/issues/19), [T20](https://github.com/fabiocasmar/travel-planner/issues/20) | To be assessed |

## Privacy

Templates are illustrative. When reporting problems or suggesting changes, use fictional examples and leave out credentials, personal information, trip confirmations, and receipts.
