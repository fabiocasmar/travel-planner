# Travel Planner · Reconstructed development history

**Simulation.** These commits illustrate the planner’s development from October to December 2026. The sequence was reconstructed on December 13, 2026 from surviving code, local artifacts, and the first product plan.

Build labels indicate work on a feature. File modification dates are approximate. The author and committer timestamps use the illustrated dates at noon (UTC−05:00). They do not establish the original commit times or release dates.

The English examples adapt selected parts of the original logic and use synthetic tests. They omit accounts, personal trip data, credentials, documents, deployment settings, and live services. Exact historical snapshots were unavailable.

## Run the examples

With Node.js 22 or later, run `node --test replay/*.test.mjs` from the repository root. No package installation, network connection, or service credentials are required.

## Reconstructed sequence

| Date | Development step | Evidence |
| --- | --- | --- |
| 2026-10-28 | Build map links for individual route legs | Approximate · routing script modification dates |
| 2026-10-29 | Group repeat visits and link to the full day | Build label · full route UI |
| 2026-11-02 | Distinguish connectivity failures from access denials | Approximate · access test modification date |
| 2026-11-11 | Turn weather and exposure into a clothing checklist | Build label · clothing checklist |
| 2026-11-17 | Use apparent temperatures during the outing | Build label · weather and clothing review |
| 2026-11-20 | Preview itinerary edits before applying them | Build label · editorial panel |
| 2026-12-01 | Separate the payer from the personal spending allowance | Build label · purchase tracking |
| 2026-12-04 | Exclude archived visits from active map stops | Approximate · archive test modification date |
| 2026-12-07 | Close the trip budget and group unvisited places | Build label · trip wrap-up |
| 2026-12-13 | Bring the prototype and planning backlog together | Confirmed date · first product repository commit |
