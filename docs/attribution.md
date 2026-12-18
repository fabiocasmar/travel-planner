# Distribution and attribution inventory

The intended client distribution is the output of `npm run build` or
`npm run build -- --with-example`. The [build script](../scripts/build.mjs) lists
the allowed inputs. Keep the [MIT license](../LICENSE) with the client. Neither
build contains the user's local records or a bundled browser.

| Component | Local review | Distribution |
| --- | --- | --- |
| Planner code, icon and landscape | The repository supplies the client, local SVGs and schematic route view. The UI uses system fonts. | Both builds include the project license. No map tiles, vendor logos or font files are bundled. |
| Guided demo | The project supplies both fictional routes, traveler nicknames and illustrative purchases. Its interface reuses the local planner icon and landscape. | The separate [demo build](demo.md) contains only the walkthrough and project license. It has no bundled browser, external imagery or private service. |
| Land outlines | [Natural Earth 110m land](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/) is [public domain](https://www.naturalearthdata.com/about/terms-of-use/). | Both builds and the hosted planner include projected land polygons and display a Natural Earth credit. |
| Optional street detail | [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright). OpenStreetMap data is available under the Open Database License. The [standard tile policy](https://operations.osmfoundation.org/policies/tiles/) governs the web service. | Hosted owners can opt in for the current map. Active maps show a linked credit. The planner bundles no tiles and makes no offline copies. |
| Optional itineraries | The project supplies the [New York example](../examples/new-york/README.md) with fictional estimates, [Lantern Harbor](../examples/harbor/template.json) and [Juniper Vale](../examples/highlands/template.json). The latter two locations and all suggested itineraries are fictional. | Only the example build includes these three inputs, together in `example.js`. The project license accompanies the package. Check actual prices, hours and availability separately. |
| esbuild 0.28.1 | MIT, copyright 2020 Evan Wallace. See `node_modules/esbuild/LICENSE.md` after installation. | Development tool. The build does not package the compiler or its platform binary. |
| Playwright Core 1.62.1 | Apache-2.0. See `node_modules/playwright-core/LICENSE`, `NOTICE` and `ThirdPartyNotices.txt`. The notice credits Microsoft and Puppeteer-derived code. | Test and screenshot automation. The client contains neither Playwright nor Chromium. |
| ical.js 2.2.1 | MPL-2.0. See `node_modules/ical.js/LICENSE`. | Independent calendar parser for automated tests only. Both browser builds exclude the parser. |
| Directions | The [transport module](../src/domain/transport.mjs) builds Google Maps direction links or opens a configured operator link. | A traveler must open a link. Maps receives the route endpoints and mode. External services have their own terms. No directions feed is redistributed. |
| Weather | A traveler can enter a local estimate. The hosted owner can request one forecast from [Open-Meteo](https://open-meteo.com/) for personal, noncommercial use under its [service terms](https://open-meteo.com/en/terms). | Data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Travel Planner converts UTC times into the stop’s time zone and adapts apparent temperature, wind and precipitation probability into clothing and pace suggestions. Forecasts remain in memory only. No API key, artwork or forecast data ships in the bundle. |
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

## Reproduce the land layer

The [source archive](https://naturalearth.s3.amazonaws.com/110m_physical/ne_110m_land.zip)
identifies itself as version 4.1.0 in `ne_110m_land.VERSION.txt`. These are the
reviewed SHA-256 digests.

| File | SHA-256 |
| --- | --- |
| `ne_110m_land.zip` | `1926c621afd6ac67c3f36639bb1236134a48d82226dc675d3e3df53d02d2a3de` |
| `ne_110m_land.shp` | `8689e6932b8e370e2ca4587cf3ba21e460b1235db37b6ed3c172c35b4a6088de` |

To regenerate, save the archive in the ignored `.private` directory, verify its
digest, then run the following from the repository root.

```sh
unzip -p .private/ne_110m_land.zip ne_110m_land.shp > .private/ne_110m_land.shp
node scripts/project-land.mjs .private/ne_110m_land.shp
git diff --exit-code -- src/domain/land.mjs
```

The converter checks the shapefile digest, projects the land rings into Web
Mercator, rounds to a 16-bit grid and removes adjacent duplicate points. The
checked-in text module allows normal builds to run offline. These generalized
outlines omit small islands and fine coastline detail.
