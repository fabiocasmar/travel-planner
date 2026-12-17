# Distribution and attribution inventory

The intended client distribution is the output of `npm run build` or
`npm run build -- --with-example`. The [build script](../scripts/build.mjs) lists
the allowed inputs. Keep the [MIT license](../LICENSE) with the client. Neither
build contains the user's local records or a bundled browser.

| Component | Local review | Distribution |
| --- | --- | --- |
| Planner code, icon and landscape | The repository supplies the client, local SVGs and schematic route view. The UI uses system fonts. | Both builds include the project license. No map tiles, vendor logos or font files are bundled. |
| Optional itinerary | The [example](../examples/new-york/README.md) describes a fictional schedule and estimates. | Only the example build contains its data. It carries no guarantee of current hours, availability or price. |
| esbuild 0.28.1 | MIT, copyright 2020 Evan Wallace. See `node_modules/esbuild/LICENSE.md` after installation. | Development tool. The build does not package the compiler or its platform binary. |
| Playwright Core 1.62.1 | Apache-2.0. See `node_modules/playwright-core/LICENSE`, `NOTICE` and `ThirdPartyNotices.txt`. The notice credits Microsoft and Puppeteer-derived code. | Test and screenshot automation. The client contains neither Playwright nor Chromium. |
| ical.js 2.2.1 | MPL-2.0. See `node_modules/ical.js/LICENSE`. | Independent calendar parser for automated tests only. Both browser builds exclude the parser. |
| Directions | The [transport module](../src/domain/transport.mjs) builds Google Maps direction links or opens a configured operator link. | A traveler must open a link. Maps receives the route endpoints and mode. External services have their own terms. No directions feed is redistributed. |
| Weather | A traveler enters a local estimate for a dated stop. | No external feed, downloaded forecast, API key or provider artwork is included. |
| Documentation captures | The [generator](../scripts/screenshots.mjs) opens the planner in offline Chromium using fictional inputs. | Two reviewed PNGs appear only in the source documentation. They remain outside the client packages. |

Review pinned tool notices again when updating dependencies. Review permission,
attribution, storage and redistribution terms before adding a data feed, incorporating
third-party assets or distributing development tools. This inventory covers the
files above. A future provider integration requires its own review.
