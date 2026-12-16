import test from 'node:test';
import assert from 'node:assert/strict';
import { directions, modes, normalizeMode } from '../src/domain/transport.mjs';

const leg = { origin: 'Dock & Gate #2', destination: 'Café + Hall?arrival=1' };

test('a driving import uses the same vehicle mode and label as a manual choice', () => {
  const imported = normalizeMode('  DRIVING ');
  assert.equal(imported, 'vehicle');
  const result = directions({ ...leg, mode: imported });
  assert.deepEqual(result, directions({ ...leg, mode: 'vehicle' }));
  assert.equal(result.label, 'Vehicle');
  assert.equal(modes.find(option => option.id === imported).label, result.label);
  assert.equal(result.warning, '');
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    api: '1', origin: leg.origin, destination: leg.destination, travelmode: 'driving',
  });
  assert.equal(url.hash, '');
});

test('known modes normalize idempotently and preserve the selected map travel mode', () => {
  for (const { id } of modes) assert.equal(normalizeMode(id), id);
  for (const [input, mode, travel] of [
    ['walk', 'walking', 'walking'], ['bike', 'cycling', 'bicycling'],
    ['taxi', 'vehicle', 'driving'], ['car', 'vehicle', 'driving'],
    ['public transport', 'transit', 'transit'], ['metro', 'subway', 'transit'],
    ['bus', 'bus', 'transit'],
  ]) {
    const result = directions({ ...leg, mode: input });
    assert.equal(result.mode, mode);
    assert.equal(new URL(result.url).searchParams.get('travelmode'), travel);
  }
});

test('unrecognized labels stay visible for correction without a default route', () => {
  for (const mode of ['Night Shuttle 7', 'constructor', '__proto__', 'toString']) {
    const result = directions({ ...leg, mode });
    assert.equal(result.mode, mode);
    assert.equal(result.label, mode);
    assert.equal(result.url, null);
    assert.match(result.warning, /mode/i);
  }
});

test('incomplete legs warn and never use inferred endpoints', () => {
  for (const missing of [
    { origin: '' }, { destination: '  ' }, { origin: null }, { destination: {} },
    { mode: ' ' }, { mode: undefined },
  ]) {
    const result = directions({ ...leg, mode: 'vehicle', ...missing });
    assert.equal(result.url, null);
    assert.ok(result.warning.length > 0);
  }
});

for (const [alias, mode] of [['rail', 'train'], ['ferry', 'ferry'], ['Cable Car', 'cable-car']]) {
  test(`${mode} requires its own destination and never borrows another operator`, () => {
    const url = `https://south.example/${mode}`;
    const services = {
      North: { [mode]: 'https://north.example/lines' },
      South: { [mode]: url },
    };
    const input = { ...leg, mode: alias, services, city: 'South' };
    const result = directions(input);
    assert.equal(result.mode, mode);
    assert.equal(result.url, url);
    assert.equal(result.warning, '');
    for (const change of [
      { city: '' }, { city: 'East' }, { services: undefined },
      { services: { South: { bus: url } } }, { services: Object.create(services) },
      { services: { South: Object.create(services.South) } }, { destination: ' ' },
    ]) {
      const incomplete = directions({ ...input, ...change });
      assert.equal(incomplete.url, null);
      assert.ok(incomplete.warning.length > 0);
    }
  });
}

test('a malformed or unsafe operator address never becomes a link', () => {
  for (const train of [
    'not a URL', 'javascript:alert(1)', 'http://rail.example/', '//rail.example/',
    'https://', 'https:rail.example', 'https://rail.example/line\nname',
    ['https://demo:pass', 'rail.example'].join('@'), 'https://rail.example\\local', {},
  ]) {
    const result = directions({ ...leg, mode: 'train', city: 'South', services: { South: { train } } });
    assert.equal(result.url, null);
    assert.ok(result.warning.length > 0);
  }
});
