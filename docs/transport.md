# Directions for a single leg

Use [the transport module](../src/domain/transport.mjs) for both the map and the list.
Populate the mode picker from `modes` and call `normalizeMode` when importing a leg.
For example, `driving` and `taxi` both become `vehicle`. Keep unfamiliar values
visible as text until a traveler corrects them.

Pass the ordered endpoint addresses, mode and optional local services to `directions`.
Use a complete place description or coordinates for each endpoint. Never infer the
origin, destination or operator from another trip. When a trip spans multiple cities,
choose the destination explicitly before looking up a service.

```js
const services = {
  [city]: { train: railUrl, ferry: ferryUrl, 'cable-car': cableCarUrl },
};
const { mode, label, url, warning } = directions({
  mode: visit.mode, origin: previous.location, destination: visit.location, city, services,
});
```

The service key must match the exact trimmed destination chosen for the leg. Use a
distinct city and region or destination ID when city names repeat. Configure only
reviewed, public HTTPS operator pages in the active trip's local context. These links
open an operator page without adding the traveler's locations. A missing or invalid
setting leaves the leg without a link. The planner cannot verify the operator behind
a configured address offline.

For walking, vehicle, cycling and public transit, the generated link contains the two
locations and opens directions in Google Maps. Bus and subway requests use general
transit routing with a warning about possible alternative services. Show the returned
label and any warning even when the URL is absent. Render a link only for a non-null
URL and open it only after a traveler requests it. Generating the link makes no network
request.

## Directions from Today

On the live Today card, tap **Directions in Google Maps** to share just the
destination and the recognized travel mode with Maps. You choose your starting
point there. For bus, subway, train, ferry or cable car, Maps receives a general
transit request. Verify the service before traveling. Use the route planner for
a local operator link. A saved offline copy offers no external directions.
