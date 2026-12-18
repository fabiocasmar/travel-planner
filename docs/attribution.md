# Distribution and attribution inventory

The intended client distribution is the output of `npm run build` or
`npm run build -- --with-example`. The [build script](../scripts/build.mjs) lists
the allowed inputs. Keep the [MIT license](../LICENSE) with the client. Neither
build contains the user's local records or a bundled browser.

| Component | Local review | Distribution |
| --- | --- | --- |
| Planner code, icon and landscape | The repository supplies the client, local SVGs and schematic route view. The UI uses system fonts. | Both builds include the project license. No map tiles, vendor logos or font files are bundled. |
| Guided demo | The project supplies both fictional routes, traveler nicknames and illustrative purchases. Its interface reuses the local planner icon and landscape. | The separate [demo build](demo.md) contains only the walkthrough and project license. It has no bundled browser, external imagery or private service. |
| Optional itineraries | The project supplies the [New York example](../examples/new-york/README.md) with fictional estimates, [Lantern Harbor](../examples/harbor/template.json) and [Juniper Vale](../examples/highlands/template.json). The latter two locations and all suggested itineraries are fictional. | Only the example build includes these three inputs, together in `example.js`. The project license accompanies the package. Check actual prices, hours and availability separately. |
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

## Reproducing the dependency inventory

The [locked inventory](dependencies.md) lists all install paths, versions
and declared licenses for build, test and cloud packages, including optional
platform variants. The private Node host uses its own dependency tree. Retain
those packages' license and notice files there. Never copy that tree into a
standalone release. The MIT notice and copyright holder in the project license
are verified against the reviewed file digest.

The cloud lockfile omits a license for limiter 1.1.5. Its installed
`node_modules/limiter/LICENSE.txt` and package metadata identify MIT,
copyright 2011 John Hurliman. This exception is limited to the reviewed
tarball integrity, location and release. Any new or changed entry needs a
fresh comparison with the installed notices and the package origin.

After reviewing dependency changes, regenerate the report and review the diff.

```sh
node --input-type=module -e "import { inventory } from './scripts/distribution.mjs'; import { writeFileSync } from 'node:fs'; writeFileSync('docs/dependencies.md', inventory(process.cwd()))"
git diff -- docs/dependencies.md
```

The private distribution audit verifies that the report still matches both
lockfiles. Declared licenses are a starting point for human review of notices,
embedded assets and redistribution requirements.
