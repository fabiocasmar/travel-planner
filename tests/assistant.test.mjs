import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantCapabilities, selectedAssistantTrip } from '../src/domain/assistant.mjs';

const origin = 'https://trips.invalid';
const metadata = {
  resource: origin + '/mcp', scopes_supported: ['trip:read', 'trip:propose'],
  authorization_servers: ['https://issuer.invalid'], bearer_methods_supported: ['header'],
};

test('guided assistant enables only the pinned same-site resource with explicit scope support', () => {
  assert.deepEqual(assistantCapabilities(origin, metadata), { proposals: true });
  assert.deepEqual(assistantCapabilities(origin, { ...metadata, scopes_supported: ['trip:read'] }), { proposals: false });
  for (const patch of [{ scopes_supported: ['trip:propose'] }, { scopes_supported: 'trip:read' },
    { resource: 'https://elsewhere.invalid/mcp' }, { resource: origin + '/mcp?other' },
    { authorization_servers: [] }, { authorization_servers: ['http://issuer.invalid'] },
    { authorization_servers: ['https://issuer.invalid?state=other'] }, { bearer_methods_supported: ['query'] }]) {
    assert.throws(() => assistantCapabilities(origin, { ...metadata, ...patch }));
  }
  assert.throws(() => assistantCapabilities('http://trips.invalid', { ...metadata, resource: 'http://trips.invalid/mcp' }));
});

test('guided assistant requires a fresh owner view for the selected trip before requesting any consent', () => {
  const trip = { tripId: 'one', revision: 3 };
  const state = { role: 'owner', trip, scope: 'a'.repeat(64), features: ['remoteMcp'] };
  assert.equal(selectedAssistantTrip(state, trip), true);
  for (const patch of [{ role: 'editor' }, { role: 'viewer' }, { scope: undefined }, { features: [] },
    { trip: { ...trip, tripId: 'two' } }, { trip: { ...trip, revision: 4 } }, { trip: null }]) {
    assert.equal(selectedAssistantTrip({ ...state, ...patch }, trip), false);
  }
});
