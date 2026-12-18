# Offline product checks

Use the Node.js version in [`.nvmrc`](../.nvmrc) and the
[installed development tools](../README.md#verify-locally) to reproduce CI.
Run `npm test` and `npm run test:browser` for the product. Both use synthetic fixtures.
File-client tests open temporary offline builds. Local connector tests launch a disposable
stdio process on loopback. No model credentials, cloud account or preconfigured
MCP server are needed.

- `npm run test:without-examples` copies tracked product inputs into a temporary directory,
  runs both suites there and compares the default build with the fallback when
  `--with-example` is requested. The files must match byte for byte. Stage new inputs
  first. The command leaves the original sample and build alone.
- `npm run test:example` requires the optional New York template. It verifies that the
  sample loads only on request, then checks a copy across New Year with its own dates,
  ordered meals and estimates, and no payments. Deleting that copy preserves an existing idea.

The [mobile pilot](mobile-pilot/README.md) includes fictional test files, a
moderator protocol and blank measurement sheets. Run `npm run test:mobile`
separately with Chromium and WebKit installed. The [evidence record](mobile-pilot/evidence.md)
separates automation results from checks requiring real travelers and devices.

The [mobile tests](../tests/mobile/pilot.mjs) exercise both kinds of package in
each engine at a 375-pixel touch viewport. The empty build imports a synthetic
template through the file picker. The other build includes the same fixture
behind the example button. Each case checks the packaged files, saves a
two-day idea, copies the template, reopens the dated trip and checks its stops
and empty ledger. After deleting the copy and reloading, the idea is the only
trip and its entire backup must still match. Both engines block external
requests. These checks require neither destination data nor a physical phone.

## Mobile and Firestore runners

On GitHub-hosted runners, **Verify mobile** and **Verify Firestore** run Node 24 from `.nvmrc` inside
the [Playwright image](https://playwright.dev/docs/docker). Chromium, WebKit
and their operating system dependencies are already installed. Each job
still installs the locked JavaScript tools with `npm ci`. This avoids the
large operating system upgrade that timed out before any tests ran.

When updating `playwright-core`, choose the matching Noble image tag from
Microsoft Container Registry. Verify the Linux amd64 manifest digest and
update the tag and digest together in both jobs. Confirm that both
engines run their test cases, including the bundled and imported templates.
For a local Linux workstation, install both engines and system libraries
with `npx --no-install playwright-core install --with-deps chromium webkit`.

### Optional private checks

The default runner is GitHub-hosted. The owner can opt a reviewed pull request
from the same private repository into one-job Linux ARM64 runners on a Mac.
For this path, the PR author, event actor and triggering actor must all be
the personal repository owner. The repository variable
`PLANNER_PRIVATE_CI_HEADS` is a temporary comma-separated list of exact
`number:headSHA` pairs. Leave it unset for ordinary use. Record an approved
pair before the synchronize event. Remove it when verification ends.

Check the queued run, author, head, base, workflow and merge tree before
starting a runner for the label `planner-<run ID>-<attempt>`. Use an isolated
environment for each job. Never run an untrusted contribution on it.
Labels alone do not enforce trust. Reject a mismatched job before checkout.
Keep the runner unprivileged, without host mounts, a Docker socket, personal
files, deployment credentials or access to the local network. Use a fresh
repository-scoped just-in-time registration per job and remove any unused
registration.

The private environment supplies the Node version in `.nvmrc`, Java 21,
Poppler, the verified emulator and the ARM64 version of the same Playwright
Noble image. Set `PLAYWRIGHT_BROWSERS_PATH` to `/ms-playwright` in that
image. Confirm the matching image digest and both browsers before use.
Each job installs locked tools. Both paths run the three original test
commands. The private path does not upload artifacts or caches. Confirm
the exact run, all three test results and the merge tree before integration.

## Verify an external pull request

Local tests and same-repository pull requests cannot establish fork permissions.
For an authorized external contribution, check the following before accepting
the [pull request workflow](../.github/workflows/verify.yml) as evidence.

1. Check that the contributor can already access the intended repository and
   its history. **Verify planner** fetches the full history. Stop if it contains
   material outside the approved scope. Never grant access to private history
   just to exercise CI.
2. Review the [fork workflow policy](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#enabling-workflows-for-forks-of-private-repositories).
   Private repositories must allow runs from forks and keep both write tokens
   and secret forwarding disabled. If the policy is unavailable or unsafe,
   leave this check pending.
3. Inspect the diff in GitHub before approving a run. Use a small synthetic
   change from an independent contributor's fork. Check the exact revision,
   including any workflow or dependency changes. This check runs on the
   GitHub-hosted runner. Keep credentials and deployment access out of it.
4. Confirm the base repository received a `pull_request` event from that fork.
   In each GitHub-hosted job's setup log, verify read-only token permissions
   without deployment or identity-token access. Check that the workflow uses
   no secrets or deployment environment. Do not print environment variables
   or probe secret values.
5. Record the run link, tested revision and results for **Verify planner**,
   **Verify Firestore** and **Verify mobile**. Confirm the emulator ran every
   test with zero skips and both mobile engines covered both packages. Keep
   logs private. A merge, release or deployment is unnecessary for this check.

## What the product tests check

| Scenario | Observable result | Tests |
| --- | --- | --- |
| Two trips with identical stop names | After reload, dates and map IDs match the selected itinerary. The solo balance is EUR 87.66 and the group of four has JPY 17,200. | [Browser](../tests/browser/product.mjs) |
| A changing itinerary | Eight visits can share one place. Duplicate visit IDs and a one-unit allocation mismatch fail without replacing the saved trip. | [Product](../tests/product.test.mjs) |
| Saved travel times | A 33-minute entry buffer leaves five minutes. A ten-minute break makes the route five minutes late. An exact fit passes and a one-minute miss fails. An absent crossing time stays unverified. | [Routes](../tests/routes.test.mjs) |
| Comparing days | The 11:30 hall deadline is missed by 14 minutes. At 11:50 there are six minutes left. Checks cover tied detours, an empty day and shuffled input. | [Recovery](../tests/recovery.test.mjs) |
| Assistant review | Declining leaves the plan unchanged. New route or visit facts invalidate the preview. Repeating an approved request produces one receipt. | [Proposals](../tests/proposals.test.mjs), [Product](../tests/product.test.mjs), [Browser](../tests/browser/product.mjs) |

The [offline recovery test](../tests/browser/product.mjs) aborts one IndexedDB write
before commit. It reloads the planner and compares the itinerary and map by visit ID.
The fixture uses EUR cents. Day one remains empty throughout.

| Checkpoint | Days two and three | Bookshop |
| --- | --- | --- |
| Decline and interrupted approval, then reload | 300 and 300 | Pending |
| Retry and repeat the same approval | 2600 and 300 | Before the museum |
| Unrelated payment of 425 and early hall visit, then reload | 3025 and 0 | Before the museum |
| Undo the approval | 725 and 0 | Pending again |

Undo keeps the payment and the actual visit date. The completed hall stays off the route.

## Failure classification

The available final summary for the private guide records 104 tests. Of
these, 103 passed, zero failed and one emulator check was skipped. A skip
does not establish a pass or a defect. These are historical totals. The
guide was not rerun, and the summary contains no case list for earlier runs.
Keep original failures and data in the private guide. If an earlier failure
is reported, review it there and record only its category and a fictional
reproduction here.

### Data and rules

| Kind | Case | Disposition |
| --- | --- | --- |
| Historical data | A particular traveler's dinner, confirmation or price | Keep these checks private. This is a classification rule, not a reported failure. |
| Rule change | Fixed numbers of stops and exact daily totals | Only [the example suite](../tests/examples/new-york.mjs) checks those values. The [product suite](../tests/product.test.mjs) allows changes in itinerary size while rejecting duplicate visit IDs and allocation mismatches. |
| Rule change | Fixed day limits, payer lists and currency assumptions found during [extraction](privacy.md#extraction-record) | [Trip tests](../tests/browser/trips.mjs) exercise day 16. The [two-trip check](../tests/browser/product.mjs) varies party size and currency precision. |

### Product regressions

These checks use synthetic cases, independent of the historical run.

| Defect | Expected result | Regression |
| --- | --- | --- |
| Adding three relative days to an idea with a currency showed a zero forecast before pricing | Missing amounts remain unknown. An explicitly free item still costs zero. | [Draft](../tests/product.test.mjs) |
| Undo after a backup lost details of a venue or its transfers | Restore opening hours, map pins and directed fares without removing later payments. | [Route undo](../tests/route-undo.test.mjs) |
| An activity linked to a deposit and its settlement could receive duplicate credit | Credit both payments once whether the activity links to the deposit or the settlement. | [Forecast](../tests/forecast.test.mjs) |
| A stale tab could replace a restored trip | Reject a save from a tab opened before deletion. | [Storage](../tests/trip-storage.test.mjs) |
| Walking links on a long route were indistinguishable to assistive technology | Give each link both endpoints in route order. Check all 15 accessible names and destinations before and after reload. | [Mobile route](../tests/mobile/long-route.mjs) |

With the [local dependencies](../README.md#verify-locally) and both mobile
browser engines installed, replay these regressions from the repository root.

```sh
node --test tests/product.test.mjs tests/route-undo.test.mjs tests/forecast.test.mjs tests/trip-storage.test.mjs tests/mobile/long-route.mjs
```
