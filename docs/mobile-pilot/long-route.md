# Long route on a phone

Use the [pilot setup](README.md) and a fresh test profile. Run this task
after the unassisted part of the pilot. A different operator can prepare
the phone in advance. Keep observation sheets outside the repository.

## Check the rendered route in one pass

Run `node scripts/route-check.mjs` from the checkout root with the local
build tools installed. This rebuilds the default `dist/` and writes one
separate, self-contained HTML file in a new ignored folder. Transfer only
that file. Use a supported browser with a clean test profile. If a phone
only previews local files, open the file on an approved isolated test
origin. The command does not start a listener or upload anything.

1. The page opens a fictional Waterfront walk using the normal restore
   flow. Wait for **First check passed** and inspect the entire map.
2. Select **Check again after reload**. The second pass must find the
   same saved trip. It fails rather than importing a new copy if the
   trip has disappeared. A direct link to the second pass is invalid.
3. Record the actual device, browser, whether **Route verified twice**
   appeared, the stop and leg counts and any visual clipping. Expand
   **Show walking links** to compare individual endpoints. On failure,
   record the first reported mismatch. Close the test and clear only
   this disposable profile when finished.

The check compares the original itinerary and route links, their accessible
names, visible endpoints and walking directions parameters. It matches
the pin centers to the rendered path and checks timeline order. The page
blocks link navigation and sends no test report. Only report a phone pass
after this check runs on the phone and the observer confirms visibility.
A desktop or emulator result remains separate.

## Manual exercise

1. Generate the test files with `node scripts/pilot-fixtures.mjs` and
   transfer only the synthetic `long-route.json` to the phone. Open the
   installed test client. Choose **Restore backup** and select the file.
2. In **Waterfront walk**, choose **Map** in the top bar. Ask the traveler to
   compare the schematic map with the timeline from Gallery 1 to Gallery 16.
   Numbering follows the line across four rows, reversing at each row.
3. Check all 15 walking links. Each leg runs from Pier N to Pier N+1. The
   first goes from Pier 1 to Pier 2 and the last ends at Pier 16. Inspect
   the destinations with the link list of a screen reader or the browser's
   link preview. Do not send requests to a mapping provider. If the device
   cannot expose the endpoints locally, record that part as blocked.
4. Reopen the trip and repeat the check. Record clipped content, zoom or
   focus problems and the first incorrect leg. Remove the test data.

| Device alias | OS and browser versions | Input | Marker order | Timeline order | Correct links out of 15 | After reload | Problems |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | |

The automated tests inspect the URL parameters and accessible names in
small browser viewports. Only record a phone result after observing an
actual device.
