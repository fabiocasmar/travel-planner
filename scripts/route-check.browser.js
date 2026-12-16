// This script is embedded only in the fictional route trial. The normal
// planner build does not import it. Keep all directions on this page.
async function runRouteCheck(backup) {
  const trip = backup.trip;
  const expected = trip.days[0].visits;
  const byId = id => document.getElementById(id);
  const report = byId('route-check');
  const status = report.querySelector('h2');
  const detail = report.querySelector('p');
  const action = report.querySelector('button');
  const key = 'route-check:' + trip.tripId;
  const again = location.hash === '#reopen-route';
  const stop = event => {
    if (event.target.closest('a')) event.preventDefault();
  };
  for (const name of ['click', 'auxclick', 'contextmenu', 'dragstart']) document.addEventListener(name, stop, true);
  function requireCheck(ok, reason) {
    if (!ok) throw new Error(reason);
  }
  async function waitFor(find) {
    for (let i = 0; i < 120; i++) {
      const node = find();
      if (node) return node;
      if (!byId('error').hidden) break;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw new Error('Allow local browser storage and retry in a clean test profile.');
  }
  function failed(error) {
    report.dataset.result = 'failed';
    status.textContent = 'Check incomplete';
    report.querySelector('strong').textContent = '';
    report.querySelector('ol').replaceChildren();
    report.querySelector('details').hidden = true;
    detail.textContent = error.constructor === Error ? error.message : 'Check local storage and reopen in a clean profile.';
    action.hidden = true;
    report.scrollIntoView({ block: 'center' });
  }

  function inspect() {
    const map = byId('day-map');
    requireCheck(map && byId('workspace').dataset.active === trip.tripId, 'Open the original test trip.');
    const pins = map.querySelectorAll('g[data-visit-id]');
    const route = map.closest('.agenda');
    const rows = route.querySelectorAll('li[data-visit-id]');
    const path = map.querySelector('polyline');
    const points = path?.points;
    const plan = byId('section-plan');
    const planStops = plan.querySelectorAll('strong[id^="activity-"]');
    requireCheck(planStops.length === 16 && pins.length === 16 && rows.length === 16 && points?.length === 16,
      'Expected 16 markers, path points and timeline entries.');
    requireCheck(route.querySelectorAll('a[data-leg-id]').length === 15 && plan.querySelectorAll('a').length === 15,
      'Expected 15 walking links in both the itinerary and the route.');
    const bounds = map.getBoundingClientRect();
    requireCheck(bounds.width > 0 && bounds.height > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1,
      'The map is clipped. Try portrait orientation at normal zoom.');
    const centers = [];
    const results = [];
    for (const [i, visit] of expected.entries()) {
      const n = i + 1;
      const pin = pins[i], row = rows[i];
      const label = n + '. ' + visit.name;
      const activity = byId('activity-' + visit.visitId);
      requireCheck(pin.dataset.visitId === visit.visitId && row.dataset.visitId === visit.visitId
        && pin.querySelector('text')?.textContent === String(n) && pin.querySelector('title')?.textContent === label
        && row.querySelector('strong')?.textContent === label && activity?.textContent === visit.name
        && planStops[i] === activity,
      'The map and itinerary disagree at stop ' + n + '.');

      const box = pin.querySelector('circle')?.getBoundingClientRect();
      const p = points.getItem(i).matrixTransform(path.getScreenCTM());
      requireCheck(box?.width > 0 && box.height > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1
        && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1
        && Math.hypot(box.left + box.width / 2 - p.x, box.top + box.height / 2 - p.y) < 2
        && centers.every(c => Math.hypot(c.x - p.x, c.y - p.y) >= box.width - 1),
      'Check the route line or overlapping markers at stop ' + n + '.');
      centers.push(p);
      if (!i) continue;

      const from = expected[i - 1].location, to = visit.location;
      const link = row.querySelector('a[data-leg-id]');
      const alternate = activity.parentElement.querySelector('a');
      const id = [trip.days[0].dayId, expected[i - 1].visitId, visit.visitId, 'walking'].join(':');
      const suffix = ' from ' + from + ' to ' + to;
      requireCheck(link?.dataset.legId === id && link.parentElement.dataset.legId === id
        && alternate && link.getClientRects().length && alternate.getClientRects().length
        && link.getAttribute('aria-label')?.endsWith(suffix) && alternate.getAttribute('aria-label')?.endsWith(suffix)
        && link.previousElementSibling?.textContent === from + ' → ' + to && link.href === alternate.href,
      'Check the endpoints displayed for leg ' + i + '.');
      const target = new URL(link.href);
      const params = target.searchParams;
      requireCheck(target.origin === 'https://www.google.com' && target.pathname === '/maps/dir/'
        && !target.hash && !target.username && !target.password && [...params].length === 4
        && params.get('api') === '1' && params.get('origin') === from
        && params.get('destination') === to && params.get('travelmode') === 'walking',
      'The directions URL for leg ' + i + ' has changed.');
      results.push(from + ' → ' + to);
    }
    return results;
  }

  try {
    const pending = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    requireCheck(again ? pending === 'checked' : !pending, 'The first check was lost. Open the trial from its original link.');
    await waitFor(() => !byId('library').hidden);
    const trips = document.querySelectorAll('#trips .trip-link');
    if (trips.length) {
      requireCheck(trips.length === 1 && trips[0].textContent === trip.title, 'Use a fresh test profile for the fictional trip.');
      trips[0].click();
    } else {
      requireCheck(!again, 'The saved trip is missing after reload. No replacement was imported.');
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(backup)], 'long-route.json', { type: 'application/json' }));
      const input = byId('restore-file');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
    }
    const map = await waitFor(() => byId('day-map'));
    requireCheck(byId('workspace').dataset.active === trip.tripId, 'Use a new profile for this version of the test trip.');
    map.parentElement.prepend(report);
    const legs = inspect();
    const list = report.querySelector('ol');
    for (const leg of legs) {
      const row = document.createElement('li');
      row.textContent = leg;
      list.append(row);
    }
    report.querySelector('details').hidden = false;
    detail.textContent = again
      ? 'The saved trip matched on both checks. Confirm that every marker is visible on this screen.'
      : 'All links match the line and the list. Reopen the saved trip to check the order again.';
    status.textContent = again ? 'Route verified twice' : 'First check passed';
    report.querySelector('strong').textContent = expected.length + '/16 stops · ' + legs.length + '/15 legs';
    report.dataset.result = again ? 'passed' : 'initial';
    if (!again) {
      action.hidden = false;
      action.onclick = () => {
        try {
          inspect();
          action.disabled = true;
          sessionStorage.setItem(key, 'checked');
          location.hash = 'reopen-route';
          location.reload();
        } catch (error) { failed(error); }
      };
    }
    requestAnimationFrame(() => report.scrollIntoView({ block: 'start', behavior: 'instant' }));
  } catch (error) { failed(error); }
}
