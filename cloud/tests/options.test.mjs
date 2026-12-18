import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEmulatorAccess } from '../access.mjs';
import { baseOf, createCloudTrips } from '../plans.mjs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { createWorkspace } from '../workspace.mjs';
import { createOptions } from '../options.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { createTrip } from '../../src/domain/trips.mjs';
import { emptyShortlist, upsertCandidate } from '../../src/domain/shortlist.mjs';
import { emptyScenarios, upsertScenario } from '../../src/domain/scenarios.mjs';
import { startMonitor, recordQuote, quoteReview } from '../../src/domain/quotes.mjs';

const projectId = process.env.GCLOUD_PROJECT;
assert.equal(projectId, 'demo-planner-test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId }, 'options-test');
const db = getFirestore(app);
after(() => deleteApp(app));
const access = createEmulatorAccess({ app, verifyIdToken: async uid =>
  ({ uid, email_verified: true, firebase: { sign_in_provider: 'google.com' } }) });
const owner = { uid: 'options-owner', token: 'options-owner' };
const options = createOptions({ db, access, ownerUid: owner.uid });
const plans = createCloudTrips(access);

async function fixture() {
  const { trip } = await plans.migrate(owner.token, createTrip({
    title: 'Private comparison', currency: 'USD', startDate: '2035-06-01', endDate: '2035-06-02',
  }));
  const { tripId, revision: tripRevision } = trip;
  const send = async (operation, extra = {}, identity = owner, handler = options) =>
    (await handler(identity, { action: 'options', tripId, tripRevision, operation, ...extra })).value;
  return { trip, tripId, send };
}

const candidate = { destination: 'Harbor', window: 'Spring' };
const proposal = {
  name: 'Two nights', destination: 'Hill', window: '', startDate: '2035-06-01', days: 3, people: 2, pace: '',
  travelMinutes: null, currency: 'USD', budgetMinor: 100000, stops: [], packageMinor: null, bufferMinor: 0, conversion: null,
  costs: { flights: 35000, accommodation: 50000, localTransport: 0, activities: 0, meals: 0 },
};

test('the owner alone can persist a private shortlist and compare against the same trip and source revisions', async () => {
  const { tripId, trip, send } = await fixture();
  const first = await send('loadShortlist');
  assert.deepEqual(first, emptyShortlist(tripId));
  const list = upsertCandidate(first, candidate);
  const saved = await send('saveShortlist', { list });
  assert.deepEqual(await send('loadShortlist'), saved);
  assert.ok(saved.revision);
  await assert.rejects(send('saveShortlist', { list }), /changed/i);
  await assert.rejects(send('saveShortlist', { list: { ...saved, tripId: 'another-trip' } }));
  await assert.rejects(send('saveShortlist', { list: { ...saved, candidates: [candidate] } }));
  await assert.rejects(send('loadShortlist', { role: 'owner' }));
  await assert.rejects(send('loadAnything'));

  const code = await access.issueInvitation(owner.token, tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', tripId, code.code);
  for (const guest of [{ uid: 'editor', token: 'editor' }, { ...owner, token: 'editor' }]) {
    await assert.rejects(send('loadShortlist', {}, guest), /access denied/i);
    await assert.rejects(send('saveShortlist', { list: saved }, guest), /access denied/i);
  }

  const scenarios = upsertScenario(emptyScenarios(tripId), proposal);
  const updated = await send('saveShortlist', { list: saved });
  await assert.rejects(send('saveScenarios', { list: scenarios, sourceRevision: saved.revision }), /changed/i);
  const current = await send('saveScenarios', { list: scenarios, sourceRevision: updated.revision });
  assert.deepEqual(await send('loadScenarios'), current);
  assert.deepEqual((await plans.load(owner.token, tripId)).trip, trip);
  assert.equal((await plans.load('editor', tripId)).trip.selectedScenario, undefined);
  await plans.apply(owner.token, tripId, { key: 'change', base: baseOf(trip), operation: {
    type: 'add', dayId: trip.days[0].dayId, visit: { name: 'Walk' },
  } });
  await assert.rejects(send('loadScenarios'), /changed/i);
  await assert.rejects(send('saveShortlist', { list: updated }), /changed/i);
});

test('promotion commits the saved scenario and a new private trip together, exactly once per list revision', async () => {
  const { tripId, send } = await fixture();
  const invitation = await access.issueInvitation(owner.token, tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', tripId, invitation.code);
  const list = upsertScenario(emptyScenarios(tripId), proposal);
  const saved = await send('saveScenarios', { list });
  const input = { revision: saved.revision, scenarioId: saved.scenarios[0].scenarioId };
  await assert.rejects(send('promote', input, { uid: 'editor', token: 'editor' }), /access denied/i);
  await assert.rejects(send('promote', { ...input, scenarioId: 'other' }));
  await assert.rejects(send('promote', { ...input, trip: {} }));
  let uncommittedId;
  const interrupted = createOptions({ db, ownerUid: owner.uid, access: {
    withTrip: (token, id, role, work) => access.withTrip(token, id, role, async scope => {
      const { value } = await work(scope);
      uncommittedId = value.tripId;
      throw new Error('Interrupted');
    }),
  } });
  await assert.rejects(send('promote', input, owner, interrupted), /interrupted/i);
  assert.equal((await db.collection('trips').doc(uncommittedId).get()).exists, false);
  assert.deepEqual(await send('loadScenarios'), saved);

  const created = await send('promote', input);
  assert.notEqual(created.tripId, tripId);
  assert.equal(created.title, proposal.name);
  assert.deepEqual((await plans.load(owner.token, created.tripId)).trip, created);
  await assert.rejects(plans.load('editor', created.tripId), /access denied/i);
  const latest = await send('loadScenarios');
  assert.deepEqual(latest.selected, created.selectedScenario);
  await assert.rejects(send('promote', input), /changed/i);
  await assert.rejects(send('saveScenarios', { list: saved }), /changed/i);
  const edited = await send('saveScenarios', { list: { ...latest, selected: null } });
  assert.deepEqual(edited.selected, created.selectedScenario);
});

test('quote approval checks the saved terms and list revision before replacing the estimate', async () => {
  const { tripId, send } = await fixture();
  const list = upsertScenario(emptyScenarios(tripId), proposal);
  const monitoring = startMonitor(list, list.scenarios[0].scenarioId,
    { category: 'flights', label: 'Flight offer', thresholdMinor: 31000 });
  const id = monitoring.monitors[0].monitorId;
  const now = Date.now();
  const quote = recordQuote(monitoring, id, {
    offer: 'Nonstop service', source: 'Fare sheet', currency: 'USD', totalMinor: 30000,
    startDate: proposal.startDate, endDate: '2035-06-03', people: 2, baggage: 'Cabin bag', roomType: '',
    taxes: 'included', cancellation: 'Nonrefundable', conditions: 'Economy',
    checkedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(),
  }, now);
  const saved = await send('saveScenarios', { list: quote });
  const { approval } = quoteReview(saved, id);
  const input = { approval, revision: saved.revision };
  await assert.rejects(send('approve', { ...input, approval: { ...approval, quoteId: 'other' } }));
  assert.deepEqual(await send('loadScenarios'), saved);
  const updated = await send('approve', input);
  assert.equal(updated.scenarios[0].costs.flights, 30000);
  await assert.rejects(send('approve', input), /changed/i);
});

test('the hosted planner can reopen a private shortlist in another browser context and promote a scenario', async t => {
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const uid = crypto.randomUUID();
  const { trip } = await plans.migrate(uid, createTrip({ title: 'Pilot' }));
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId: trip.tripId, assets });
  const dispatch = input => workspace.dispatch({ uid, token: uid }, input);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const origin = 'https://planner.example.test';

  async function open() {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.origin, origin);
      if (request.method() === 'POST') {
        assert.equal(url.pathname, '/planner/api');
        return route.fulfill({ json: await dispatch(request.postDataJSON()) });
      }
      const name = url.pathname.slice('/planner/'.length) || 'index.html';
      const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
      return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
    });
    await page.goto(origin + '/planner/');
    return {
      page, click: name => page.getByRole('button', { name, exact: true }).click(),
      fill: (name, text) => page.getByLabel(name, { exact: true }).fill(text),
    };
  }

  const first = await open();
  await first.click('Save an idea');
  await first.fill('Trip name', 'Outing');
  await first.fill('Currency', 'USD');
  await first.click('Save idea');
  await first.click('Compare destinations');
  await first.click('Add destination');
  await first.fill('Destination', 'Bay');
  await first.fill('Travel window', 'Spring');
  await first.fill('Estimate currency', 'USD');
  await first.fill('Estimated total', '850');
  await first.click('Add to comparison');
  await first.click('Save candidate');
  await first.page.getByText('Saved', { exact: true }).waitFor();
  await first.page.close();

  const second = await open();
  await second.click('Outing');
  await second.page.locator('#language').selectOption('es');
  await second.click(planner['Compare scenarios']);
  await second.click(planner['Use saved destination']);
  await second.fill(planner['Scenario name'], 'Weekend');
  await second.fill(planner['Days'], '2');
  await second.click(planner['Save scenario']);
  await second.click(planner['Promote']);
  await second.click(planner['Create independent trip']);
  await second.page.getByRole('heading', { level: 1, name: 'Weekend', exact: true }).waitFor();
  const { trips } = await dispatch({ action: 'list' });
  const { trip: promoted } = await plans.load(uid, trips.find(row => row.title === 'Weekend').tripId);
  assert.equal(promoted.forecastSettings.items[0].label, planner['Complete package']);
  assert.equal(promoted.participants[0].name, planner['Traveler '] + '1');
  assert.deepEqual(trips.map(row => row.title).sort(), ['Outing', 'Pilot', 'Weekend']);
  assert.deepEqual(errors, []);
});

test('promotion accepts a supported language only and translates just generated labels', async () => {
  const { tripId, send } = await fixture();
  const list = upsertScenario(emptyScenarios(tripId), { ...proposal, name: 'Meals', pace: 'Flights', travelMinutes: 45 });
  const saved = await send('saveScenarios', { list });
  const input = { revision: saved.revision, scenarioId: saved.scenarios[0].scenarioId };
  for (const language of ['invalid', null, ['es'], { Flights: 'Other' }]) {
    await assert.rejects(send('promote', { ...input, language }));
  }
  const created = await send('promote', { ...input, language: 'es' });
  assert.equal(created.title, 'Meals');
  assert.ok(created.planning.notes.startsWith(planner['Planned pace · '] + 'Flights\n' + planner['Estimated travel time · '] + '45 min'));
  assert.equal(created.forecastSettings.items[0].label, planner.Flights);
  assert.equal(created.participants[1].name, planner['Traveler '] + '2');
  assert.deepEqual((await plans.load(owner.token, created.tripId)).trip, created);
});
