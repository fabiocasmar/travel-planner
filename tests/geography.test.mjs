import test from 'node:test';
import assert from 'node:assert/strict';
import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { confirmVisit, postponeVisit } from '../src/domain/visits.mjs';
import { clusters, fitView, mapPins, moveView, projectPoint, screenPoint, visibleTiles, zoomView } from '../src/domain/geography.mjs';
import { land } from '../src/domain/land.mjs';

const pin = (lat, lon) => ({ point: projectPoint(lat, lon) });

test('the local land layer uses real bounded rings and projection rejects missing or polar coordinates', () => {
  assert.ok(land.length > 100 && land.length < 200);
  for (const ring of land) {
    assert.match(ring, /^M\d+ \d+(L\d+ \d+){2,}Z$/);
    assert.ok(ring.match(/\d+/g).every(n => n >= 0 && n <= 65535));
  }
  assert.deepEqual(projectPoint(0, 0), { x: .5, y: .5 });
  assert.deepEqual(projectPoint(0, -180), projectPoint(0, 180));
  for (const [lat, lon] of [[null, 0], [0, null], [NaN, 0], [0, Infinity], [90, 0], [-86, 0], [0, 181]]) {
    assert.equal(projectPoint(lat, lon), null);
  }
});

test('a date line crossing fits the short arc, keeps missing positions numbered and wraps only the longitude', () => {
  const pins = [pin(-18, 179.8), pin(null, null), pin(-18, -179.7)];
  const view = fitView(pins, 320, 300);
  const [a, , b] = pins.map(row => row.point && screenPoint(row.point, view));
  assert.ok(view.zoom >= 8);
  assert.ok(a.x > 22 && b.x < 298 && a.x < b.x);
  assert.ok(Math.abs(a.y - 150) < .01);
  assert.ok(Math.abs((a.x + b.x) / 2 - 160) < .01);
  assert.deepEqual(clusters(pins, view).map(group => group.pins[0]), [pins[0], pins[2]]);
  const moved = moveView(view, 100000, -100000000);
  assert.ok(moved.x >= 0 && moved.x < 1);
  assert.equal(moved.y, 0);
  assert.equal(zoomView(view, 100).zoom, 18);
  assert.equal(zoomView(view, -100).zoom, 0);
  assert.equal(fitView([], 320, 300), null);
  assert.equal(fitView([pin(null, null)], 320, 300), null);
});

test('cluster groups keep every duplicate reachable and split nearby markers at closer scales', () => {
  const pins = [pin(0, 0), pin(0, .01), pin(0, 0)];
  const view = fitView(pins, 320, 310);
  const wide = clusters(pins, zoomView(view, -6));
  assert.equal(wide.length, 1);
  assert.deepEqual(wide[0].pins, pins);
  assert.deepEqual(clusters(pins, view).map(group => group.pins.length), [2, 1]);
  const route = Array.from({ length: 3000 }, (_, index) => pin(1, -1 + index / 2000));
  const combined = clusters(route, fitView(route, 320, 360));
  assert.ok(combined.length < 8);
  assert.equal(new Set(combined.flatMap(group => group.pins)).size, route.length);
});

test('world fitting includes widely separated pins, and only tiles in the viewport are eligible', () => {
  const points = [pin(-81, -150), pin(17, 178), pin(83, 0)];
  const all = fitView(points, 260, 310);
  for (const { point } of points) {
    const { x, y } = screenPoint(point, all);
    assert.ok(x >= 22 && x <= 238 && y >= 22 && y <= 288);
  }
  for (const zoom of [0, 1, 10, 18]) {
    const view = { ...all, x: 0, y: .5, width: 640, zoom };
    const tiles = visibleTiles(view);
    assert.ok(tiles.length && tiles.length <= 12);
    for (const { column, row, x, y } of tiles) {
      assert.ok(column >= 0 && column < 2 ** zoom && row >= 0 && row < 2 ** zoom);
      assert.ok(x < view.width && y < view.height && x + 256 > 0 && y + 256 > 0);
    }
  }
});

test('day filters preserve itinerary identity and order across missing locations, completed and postponed stops', () => {
  let trip = createTrip({ title: 'Northern route', startDate: '2036-09-19', endDate: '2036-09-20' });
  const [first, last] = trip.days;
  for (const name of ['One', 'Two', 'Three', 'Four']) trip = addVisit(trip, first.dayId, { name });
  trip = addVisit(trip, last.dayId, { name: 'Two' });
  const [done, plain, located, later] = trip.days[0].visits;
  trip = confirmVisit(trip, done.visitId, { actualDate: first.date });
  trip = postponeVisit(trip, later.visitId);
  trip = configureRoute(trip, { stops: [{ visitId: located.visitId, latitude: 0, longitude: 0 }] });
  const pins = mapPins(trip, '');
  assert.deepEqual(pins.map(stop => [stop.day, stop.position, stop.number, stop.name]),
    [[1, 1, 1, 'Two'], [1, 2, 2, 'Three'], [2, 1, 3, 'Two']]);
  assert.equal(pins[0].visitId, plain.visitId);
  assert.equal(pins[0].point, null);
  assert.deepEqual(pins[1].point, { x: .5, y: .5 });
  assert.deepEqual(mapPins(trip, last.dayId).map(row => row.number), [1]);
  assert.deepEqual(mapPins(trip, 'other'), []);
});

test('a restored day with the literal ID all remains distinct from the all-days filter', () => {
  const trip = createTrip({ title: 'Two stops', relativeDays: 2 });
  trip.days[0].dayId = 'all';
  const first = addVisit(trip, 'all', { name: 'Morning' });
  const second = addVisit(first, first.days[1].dayId, { name: 'Evening' });
  assert.equal(mapPins(second, 'all').length, 1);
  assert.equal(mapPins(second, '').length, 2);
});
