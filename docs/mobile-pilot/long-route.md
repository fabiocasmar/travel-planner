# Long route on a phone

Use the [pilot setup](README.md) and a fresh test profile. Run this task
after the unassisted part of the pilot. A different operator can prepare
the phone in advance. Keep observation sheets outside the repository.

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
