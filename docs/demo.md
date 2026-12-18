# Guided Travel Planner demo

Explore two fictional trips with three sample travelers. Try the route
and expense controls without opening an account or entering personal
details. This package uses the planner's template, scheduling, completion
and expense calculations. It has its own interface and keeps all changes
in this tab's memory.

## Open from disk

Use the locked dependencies with the repository's Node version. Run the
following command from the repository root.

```sh
npm run build:demo
```

Open `dist-demo/index.html` directly. Keep the six files together, including
the license. The file demo works offline, even if browser storage is
blocked. The language selector switches between English and Spanish
without resetting progress.

## Try the walkthrough

1. Start in **Briar Quay**. The group has already shared an €18 tram
   purchase. Review the two days and the three €6 shares.
2. Choose **Move to day 2**. The lookout moves to the end of the second
   day. Choose **Mark as visited** to record the first activity on day 1.
3. Choose a lunch total and payer. The €30.01 example previews €10.01,
   €10.00 and €10.00. Select **Save lunch split**. Check the two purchases,
   the €48.01 total and the balances. No real payment is made.
4. Choose **Try the other trip** for **Ember Ridge**. The trip selector
   can switch routes at any point. Each remembers its own progress,
   payer and sample amount within this page.
5. Choose **Reset demo** once. Both routes return to their original
   schedules, expense examples and choices. The language remains selected.
   Reloading the page also restarts the walkthrough and returns to English.

A click or tap advances one step. The next button ignores repeat taps
for half a second. On a phone, the lunch total and payer can appear
under your finger after **Mark as visited**. Their labels and menus
ignore taps for the same interval. You can use the keyboard immediately.
**Reset demo** also ignores a second tap for half a second.

Each tab is independent. Reset never clears browser data. The demo has
no free-text input, file import, export, sign-in, sharing grant, assistant
connection or planner storage adapter. There is no interaction with a
personal library, including when a planner tab is already open.

## Serve on a private loopback origin

Build first, then run the local server when an HTTP origin is needed.

```sh
npm run serve:demo
```

Open the complete private address printed in the terminal on the same
machine. Each start selects a fresh loopback port and random path.
Keep the address private and stop the server with Ctrl+C. No other
process needs to run. Local hosting serves static files only. The page
can complete the walkthrough offline after the initial load. Reloading
the hosted page requires its local server again.

The server listens only on `127.0.0.1`. It compares the dedicated package
to a fresh build before serving its verified in-memory bytes. It accepts
only GET and HEAD requests for the six known files under that path.
The root, query strings, unrelated origins, unknown routes and mutation
requests receive no data. The server accepts no command-line host or
port option. Its private local address does not authenticate users.
Do not expose it through a tunnel, publish the address or install the
demo on the planner's production origin.

## Recover from a rejected demo folder

The build, audit and server all reject extra files, including hidden files.
On macOS, browsing the folder in Finder can create `.DS_Store`. Inspect
the folder privately with `ls -la dist-demo/` or show hidden files in
Finder with Command-Shift-Period. Keep only the six generated files
`index.html`, `app.js`, `styles.css`, `icon.svg`, `landscape.svg` and `LICENSE`
in this directory. Check for links as well as unfamiliar files.

If the folder has unexpected entries, move it to a safe private location
outside the checkout. Keep the original until you have reviewed its
contents. If the package is missing or stale, rebuild it with
`npm run build:demo`. Then rerun `npm run audit:demo` from a clean checkout
before starting `npm run serve:demo` again. The commands never delete
unfamiliar entries or print their names in a package error.

## Inspect or retire the demo

The default and optional planner packages use `dist/`. The standalone
demo writes only `dist-demo/`. It works without the optional examples.
A linked output, extra file or unexpected import stops the demo build
instead of deleting unrelated files.

From a clean checkout with the locked Node and esbuild versions, run
`npm run audit:demo` after building. The audit checks source bytes,
licenses, the file allowlist and an independent rebuild. It reports the
demo's own file sizes and SHA-256 digests. A successful audit does not
authorize publication. The demo and optional-example flags cannot be
combined. To retire a local demonstration, close the tabs and stop any
loopback server. The dedicated generated folder can be removed separately
without changing the planner.

See [local verification](validation/r36.md) for scope and limitations.
