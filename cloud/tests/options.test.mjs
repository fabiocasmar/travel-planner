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

test('private alternatives recheck every owner, source and estimate and never inherit charges or guests', async () => {
  const { alternativesFixture, estimate, withPrivateEstimate } = await import('../../tests/alternatives-fixture.mjs');
  const { first, second } = alternativesFixture();
  const insert = async (trip, uid = owner.uid) => (await plans.migrate(uid, { ...trip, revision: 0 })).trip;
  const a = await insert(withPrivateEstimate(first)), b = await insert(second);
  const grant = await access.issueInvitation(owner.token, a.tripId, { recipientUid: 'editor', role: 'editor' });
  await access.redeemInvitation('editor', a.tripId, grant.code);
  const send = async (operation, extra, identity = owner) => (await options(identity,
    { action: 'options', operation, tripId: a.tripId, tripRevision: a.revision, ...extra })).value;
  const list = await send('saveScenarios', { list: upsertScenario(emptyScenarios(a.tripId), estimate) });
  const ref = trip => ({ tripId: trip.tripId, revision: trip.revision, scenarioId: null, listRevision: null });
  const scenario = { ...ref(a), scenarioId: list.scenarios[0].scenarioId, listRevision: list.revision };
  const data = { choices: [ref(a), ref(b), scenario], title: 'Fresh trip', winner: 0, copyId: crypto.randomUUID() };
  const create = (patch = {}, identity) => send('branch', { selection: { ...data, ...patch } }, identity);
  await assert.rejects(create({}, { uid: 'editor', token: 'editor' }), /denied/i);
  await assert.rejects(create({}, { uid: owner.uid, token: 'editor' }), /denied/i);
  const foreign = await insert(createTrip({ title: 'Other owner' }), 'other-owner');
  await assert.rejects(create({ choices: [ref(a), ref(foreign)] }), /denied/i);
  await assert.rejects(create({ choices: [ref(a), { ...ref(b), revision: b.revision + 1 }] }), /changed/i);
  await assert.rejects(create({ expenses: [] }));
  const copy = await create();
  assert.equal(copy.title, data.title);
  assert.equal(copy.participants[0].name, 'Traveler 1');
  assert.equal(copy.forecastSettings.items[0].label, 'Estimate 1');
  assert.deepEqual(copy.expenses, []);
  assert.doesNotMatch(JSON.stringify(copy), /Private/);
  await assert.rejects(plans.load('editor', copy.tripId), /denied/i);
  await assert.rejects(create(), /exists/i);
  const localized = await send('branch', { selection: { ...data, copyId: crypto.randomUUID() }, language: 'es' });
  assert.equal(localized.forecastSettings.items[0].label, planner['Estimate '] + '1');
  assert.equal(localized.forecastSettings.items[0].estimateMinor, 1739);
  assert.equal(localized.participants[1].name, planner['Traveler '] + '2');
  assert.doesNotMatch(JSON.stringify(localized), /Private/);
  await assert.rejects(plans.load('editor', localized.tripId), /denied/i);
  const branch = await create({ winner: 2, copyId: crypto.randomUUID() });
  assert.equal(branch.days[0].visits[0].name, 'Seabirds');
  assert.deepEqual(branch.expenses, []);
  assert.deepEqual(await send('loadScenarios', {}), list);
  assert.deepEqual((await plans.load(owner.uid, a.tripId)).trip, a);
  const changed = upsertScenario(list, { ...estimate, packageMinor: 40000 }, scenario.scenarioId);
  await send('saveScenarios', { list: changed });
  const unused = crypto.randomUUID();
  await assert.rejects(create({ copyId: unused }), /changed/i);
  assert.equal((await db.collection('trips').doc(unused).get()).exists, false);
});

test('private alternatives distinguish the verified owner’s deletions from unknown or foreign trips', async () => {
  const uid = crypto.randomUUID(), owner = { uid, token: uid };
  const { trip: pilot } = await plans.migrate(uid, createTrip({ title: 'Original' }));
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId: pilot.tripId });
  const send = (input, identity = owner) => workspace.dispatch(identity, input);
  const insert = async title => (await send({ action: 'save', trip: createTrip({ title }), expectedRevision: null })).trip;
  const a = await insert('Ridge'), b = await insert('Hill');
  const { trip: foreign } = await plans.migrate('other-owner', createTrip({ title: 'Elsewhere' }));
  const ref = ({ tripId, revision }) => ({ tripId, revision, scenarioId: null, listRevision: null });
  const branch = (row, winner = 0) => {
    const chosen = winner === 0 ? a : row;
    return { action: 'options', operation: 'branch', tripId: chosen.tripId, tripRevision: chosen.revision,
      selection: { choices: [ref(a), ref(row)], title: 'Private choice', winner, copyId: crypto.randomUUID() } };
  };
  const load = row => ({ action: 'options', operation: 'loadAlternative', tripId: row.tripId, tripRevision: row.revision });
  await send({ action: 'delete', tripId: b.tripId, expectedRevision: b.revision });
  for (const request of [branch(b), branch(b, 1), load(b)]) {
    await assert.rejects(send(request), /changed/i);
    await assert.rejects(send(request, { uid, token: 'other-owner' }), /access denied/i);
  }
  for (const row of [foreign, { ...foreign, tripId: crypto.randomUUID() }]) {
    for (const request of [branch(row), branch(row, 1), load(row)]) await assert.rejects(send(request), /access denied/i);
  }
  assert.deepEqual((await send({ action: 'list' })).trips.map(row => row.title).sort(), ['Original', 'Ridge']);
});

test('hosted alternatives start a private trip once after review and never replay an interrupted reply', { timeout: 60000 }, async t => {
  const { alternativesFixture, estimate, copyInSpanish } = await import('../../tests/alternatives-fixture.mjs');
  const { first, second } = alternativesFixture();
  const assets = await buildClient(fileURLToPath(new URL('../../', import.meta.url)), { hosted: true });
  const uid = crypto.randomUUID();
  const { trip: a } = await plans.migrate(uid, { ...first, revision: 0 });
  const workspace = createWorkspace({ db, access, ownerUid: uid, tripId: a.tripId, assets });
  const dispatch = input => workspace.dispatch({ uid, token: uid }, input);
  const { trip: b } = await dispatch({ action: 'save', trip: { ...second, revision: 0 }, expectedRevision: null });
  const invitation = await access.issueInvitation(uid, a.tripId, { recipientUid: 'viewer', role: 'viewer' });
  await access.redeemInvitation('viewer', a.tripId, invitation.code);
  const saved = (await dispatch({
    action: 'options', operation: 'saveScenarios', tripId: a.tripId, tripRevision: a.revision,
    list: upsertScenario(emptyScenarios(a.tripId), { ...estimate, conversion: { currency: 'EUR', rate: '3.1', date: '2020-01-03' } }),
  })).value;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
  page.setDefaultTimeout(6000);
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.name));
  const origin = 'https://planner.example.test';
  let lose = false, pauseCopy, pauseLoad, removeSource = false;
  let initial = { sent: Promise.withResolvers(), resume: Promise.withResolvers() };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      if (removeSource && body.operation === 'branch') {
        await dispatch({ action: 'delete', tripId: b.tripId, expectedRevision: b.revision });
        await assert.rejects(dispatch(body), /changed/i);
        return route.fulfill({ status: 409 });
      }
      const json = await dispatch(body);
      if (initial && body.operation === 'loadAlternative' && body.tripId === a.tripId) {
        initial.sent.resolve();
        await initial.resume.promise;
      }
      if (pauseLoad && body.operation === 'loadAlternative' && body.tripId === b.tripId) {
        const hold = pauseLoad;
        pauseLoad = null;
        hold.sent.resolve();
        await hold.resume.promise;
      }
      if (body.operation === 'branch') {
        writes.push(body);
        if (pauseCopy) {
          pauseCopy.sent.resolve();
          await pauseCopy.resume.promise;
        }
        if (lose) return route.abort();
      }
      return route.fulfill({ json });
    }
    const name = url.pathname.slice('/planner/'.length) || 'index.html';
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', svg: 'image/svg+xml' };
    return route.fulfill({ contentType: types[name.split('.').at(-1)], body: assets.get(name) });
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare trips' });
  const open = async (interrupt = false) => {
    await page.goto(origin + '/planner/#trip=' + a.tripId);
    await page.getByRole('heading', { name: a.title, exact: true }).waitFor();
    await click('Compare trips');
    await dialog.getByLabel('Add a saved plan').selectOption({ label: 'Scenario · Island retreat' });
    await click('Add plan');
    const current = pauseLoad;
    await dialog.getByLabel('Saved trip').selectOption(b.tripId);
    if (interrupt) {
      await current.sent.promise;
      try {
        assert.equal(await dialog.locator('[role=status]').textContent(), 'Loading saved plans…');
        await click('Start from Island retreat');
        assert.equal(await dialog.locator('[role=status]').textContent(), '');
        await click('Back to comparison');
      } finally {
        current.resume.resolve();
      }
    }
    await dialog.getByLabel('Add a saved plan').selectOption({ label: 'Trip · Mountain trail' });
    await click('Add plan');
    assert.match(await dialog.getByRole('table').innerText(), /24\.80/);
    assert.match(await dialog.getByRole('table').innerText(), /2020-01-03/);
    await click('Start from Island retreat');
    await dialog.getByLabel('New trip name').fill('https://example.invalid/');
    await click('Create private trip');
    await dialog.getByText(/Remove contact or booking details/).waitFor();
    await dialog.getByLabel('New trip name').fill(lose ? 'Lost reply' : 'Fresh choice');
    await click('Create private trip');
  };
  // A slow first response must not let another selection cancel the
  // request that supplies the original trip's comparison column.
  await page.goto(origin + '/planner/#trip=' + a.tripId);
  await page.getByRole('heading', { name: a.title, exact: true }).waitFor();
  await click('Compare trips');
  await initial.sent.promise;
  const source = dialog.getByLabel('Saved trip');
  try {
    assert.ok(await source.isDisabled());
    assert.ok(await dialog.getByLabel('Comparison currency').isHidden());
    assert.ok(await dialog.getByRole('button', { name: 'Cancel', exact: true }).isEnabled());
  } finally {
    initial.resume.resolve();
  }
  await source.selectOption(b.tripId);
  initial = null;
  await dialog.getByLabel('Add a saved plan').selectOption({ label: 'Trip · Mountain trail' });
  await click('Add plan');
  const columns = await dialog.getByRole('table').innerText();
  assert.ok(columns.includes(a.title) && columns.indexOf(a.title) < columns.indexOf(b.title));
  assert.equal(writes.length, 0);
  await click('Cancel');
  await open();
  await page.getByText('Fresh choice', { exact: true }).first().waitFor();
  assert.equal(writes.length, 1);
  assert.doesNotMatch(JSON.stringify(writes), /Private|Seabirds|South island/);
  const found = await plans.load(uid, writes[0].selection.copyId);
  assert.deepEqual(found.trip.expenses, []);
  assert.equal(found.trip.days[0].visits[0].name, 'Seabirds');
  await assert.rejects(plans.load('viewer', found.trip.tripId), /denied/i);
  await assert.rejects(workspace.dispatch({ uid: 'viewer', token: 'viewer' }, writes[0]), /denied/i);
  await page.reload();
  await page.getByText('Fresh choice', { exact: true }).first().waitFor();
  lose = true;
  await open();
  await dialog.getByText(/Could not confirm the new trip/).waitFor();
  assert.ok(await dialog.getByRole('button', { name: 'Create private trip' }).isDisabled());
  await click('Cancel');
  await click('My trips');
  await page.getByRole('button', { name: 'Lost reply', exact: true }).waitFor();
  assert.equal(writes.length, 2);
  const current = await dispatch({ action: 'options', operation: 'loadScenarios', tripId: a.tripId, tripRevision: a.revision });
  assert.deepEqual(current.value, saved);

  const hold = () => ({ sent: Promise.withResolvers(), resume: Promise.withResolvers() });
  for (const drop of [false, true]) {
    lose = drop;
    pauseCopy = hold();
    try {
      await open();
      await pauseCopy.sent.promise;
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      assert.ok(await dialog.isVisible());
      // Some system gestures bypass cancel. Force a close with a live request.
      await dialog.evaluate(node => node.close());
      const compare = page.getByRole('button', { name: 'Compare trips', exact: true });
      assert.ok(await compare.isDisabled());
      await click('My trips');
      await click(b.title);
      await click('Compare trips');
      await dialog.getByLabel('Saved trip').selectOption(a.tripId);
      await dialog.getByLabel('Add a saved plan').selectOption({ label: 'Scenario · Island retreat' });
      await click('Add plan');
      assert.ok(await dialog.getByRole('button', { name: 'Start from Island retreat' }).isDisabled());
      await click('Cancel');
      await click('My trips');
      await click(a.title);
      assert.ok(await compare.isDisabled());
      pauseCopy.resume.resolve();
      await page.getByText(drop ? /Could not confirm the new trip/ : /Copy saved. Open My trips/).waitFor();
      assert.ok(await compare.isEnabled());
      assert.equal(writes.length, drop ? 4 : 3);
    } finally {
      pauseCopy.resume.resolve();
      pauseCopy = null;
    }
  }
  lose = false;
  pauseLoad = hold();
  await open(true);
  await page.getByText('Fresh choice', { exact: true }).first().waitFor();
  assert.equal(writes.length, 5);
  removeSource = true;
  await open();
  await dialog.getByRole('alert').filter({ hasText: /changed or was removed/ }).waitFor();
  assert.equal(await dialog.getByLabel('New trip name').inputValue(), 'Fresh choice');
  assert.equal(writes.length, 5);
  await click('Cancel');
  removeSource = false;
  await copyInSpanish(page, estimate.name, 'Activities');
  assert.equal(writes.at(-1).language, 'es');
  assert.doesNotMatch(JSON.stringify(writes.at(-1)), /Private|Seabirds|South island/);
  const { trip: copy } = await plans.load(uid, writes.at(-1).selection.copyId);
  assert.equal(copy.title, 'Activities');
  assert.equal(copy.participants[0].name, planner['Traveler '] + '1');
  assert.equal(copy.forecastSettings.items[0].label, planner['Complete package']);
  assert.equal(copy.forecastSettings.items[0].estimateMinor, estimate.packageMinor);
  await assert.rejects(plans.load('viewer', copy.tripId), /denied/i);
  assert.deepEqual(errors, []);
});

test('branch accepts only a supported language beside the selection and reads labels from authorized records', async () => {
  const { trip, tripId, send } = await fixture();
  const list = await send('saveScenarios', { list: upsertScenario(emptyScenarios(tripId), {
    ...proposal, destination: 'Flights', stops: [{ name: 'Meals', day: 1, mode: '' }],
  }) });
  const ref = { tripId, revision: trip.revision, scenarioId: null, listRevision: null };
  const selection = { title: 'Accommodation', copyId: crypto.randomUUID(), winner: 1,
    choices: [ref, { ...ref, scenarioId: list.scenarios[0].scenarioId, listRevision: list.revision }] };
  for (const language of ['invalid', 'es-ES', null, false, ['es'], { Flights: 'Custom' }]) {
    await assert.rejects(send('branch', { selection, language }), TypeError);
  }
  await assert.rejects(send('loadAlternative', { language: 'es' }), TypeError);
  await assert.rejects(send('branch', { selection: { ...selection, language: 'es' } }), TypeError);
  await assert.rejects(send('branch', { selection, language: 'es', labels: ['Custom'] }), TypeError);
  await assert.rejects(send('branch', { selection, language: 'es' }, { uid: owner.uid, token: 'viewer' }), /denied/i);
  assert.equal((await db.collection('trips').doc(selection.copyId).get()).exists, false);
  const copy = await send('branch', { selection, language: 'es' });
  assert.equal(copy.title, 'Accommodation');
  assert.deepEqual(copy.destinations, ['Flights']);
  assert.equal(copy.days[0].visits[0].name, 'Meals');
  assert.equal(copy.forecastSettings.items[0].label, planner.Flights);
  assert.equal(copy.participants[0].name, planner['Traveler '] + '1');
  assert.deepEqual((await plans.load(owner.token, copy.tripId)).trip, copy);
  assert.deepEqual(await send('loadScenarios'), list);
});
