import { planner } from '../src/i18n/planner.mjs';
import { chooseLanguage, feedback, t } from '../src/i18n/language.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { historyPreview, lifetime } from '../src/domain/history.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';
import { createTrip, updateTrip } from '../src/domain/trips.mjs';
import { createBriefRequest, offlineBrief, proposalFromBrief } from '../src/domain/brief.mjs';
import { approveProposal, previewProposal } from '../src/domain/proposals.mjs';
import { confirmVisit } from '../src/domain/visits.mjs';
import { setPlanning } from '../src/domain/ideas.mjs';
import { pastTrip } from './history-fixture.mjs';

async function scenario() {
  const storage = createMemoryTripStorage();
  const past = await storage.saveTrip(pastTrip());
  const current = await storage.saveTrip(createTrip({ title: 'Next break', currency: 'EUR' }));
  const request = createBriefRequest(current, { brief: 'Two days in Bay' });
  return { past, current, request, storage };
}

test('only selected completed trips and fields contribute coarse, nameless bands to the preview', async () => {
  const { current, past, storage } = await scenario();
  const other = await storage.saveTrip(pastTrip('Other trip', 'JPY'));
  const preview = historyPreview(current, [past], ['pace', 'spending']);
  assert.deepEqual(preview.summary, {
    typicalWalk: 'under 10 minutes',
    dailySpending: ['EUR 100 to under 200'],
  });
  const summary = JSON.stringify(preview.summary);
  for (const value of ['Canary', 'Bay', 'JPY', '12345', '2030', 'pier', 'gallery', past.tripId, past.days[0].dayId]) {
    assert.ok(!summary.includes(value));
  }
  assert.equal(historyPreview(current, [past, other], ['spending']).summary.dailySpending.length, 2);
  for (const sources of [[], [current], [past, past], [updateTrip(past, { planning: { ...past.planning, stage: 'Planning' } })]]) {
    assert.throws(() => historyPreview(current, sources, ['pace']));
  }
  for (const fields of [[], ['notes'], ['spending', 'spending']]) {
    assert.throws(() => historyPreview(current, [past], fields));
  }
});

test('only accepted suggestions enter local review and unvisited places remain unconfirmed', async () => {
  const { current, past, request, storage } = await scenario();
  const preview = historyPreview(current, [past], ['activities', 'skipped', 'pace', 'spending']);
  assert.deepEqual(preview.summary.activities, ['art']);
  assert.deepEqual(preview.summary.unvisited, [{ name: 'Old pier', city: 'Bay' }, { name: 'Private garden', city: 'Bay' }]);
  preview.summary.unvisited[0].name = 'Changed after preview';
  const grant = preview.grant(storage);
  assert.deepEqual(await grant.suggest(request, []), offlineBrief(request));
  const choices = grant.choices;
  const index = pattern => choices.findIndex(row => pattern.test(row.label));
  const reply = await grant.suggest(request, [index(/Old pier/), index(/art outing/), index(/transit/), index(/costs/)]);
  assert.match(JSON.stringify(reply), /Old pier/);
  assert.match(JSON.stringify(reply), /art gallery/);
  assert.match(JSON.stringify(reply), /EUR 100 to under 200/);
  assert.doesNotMatch(JSON.stringify(reply), /Canary|Private garden|12345|Changed after preview/);
  assert.equal(reply.days[0].visits[1].mode, 'transit');
  const review = { now: Date.now(), canEdit: true };
  const proposal = proposalFromBrief(current, request, reply, 'history');
  const checked = await previewProposal(current, proposal, review);
  assert.equal(current.days.length, 0);
  const next = await approveProposal(current, checked, review);
  const added = next.days[0].visits.find(v => v.name === 'Old pier');
  assert.notEqual(added.visitId, past.days[0].visits[2].visitId);
  assert.equal(added.location, '');
  assert.equal(added.note, '');
  assert.equal(next.visitFacts?.length ?? 0, 0);
  assert.equal(next.budgetMinor, null);
  assert.deepEqual(next.expenses, []);
  assert.deepEqual(await storage.loadTrip(past.tripId), past);
  await assert.rejects(grant.suggest(request, [-1]));
  await assert.rejects(grant.suggest({ ...request, tripId: past.tripId }, [0]));
});

test('current needs take precedence over inferred pace, activity, spending and another destination', async () => {
  const { current, past, storage } = await scenario();
  const grant = historyPreview(current, [past], ['activities', 'skipped', 'pace', 'spending']).grant(storage);
  const request = createBriefRequest(current, {
    brief: 'A walking weekend in Hills', refinement: 'Focus on nature with a small budget',
  });
  const result = await grant.suggest(request, grant.choices.map((_, i) => i));
  assert.deepEqual(result.days, offlineBrief(request).days);
  assert.doesNotMatch(JSON.stringify(result), /Canary|Bay|pier|EUR 100|gallery/);
});

test('a grant ends on revocation, timeout, deletion, source changes or edits to the target', async () => {
  for (const event of ['revoke', 'expire', 'edit', 'delete', 'target']) {
    const { current, past, request, storage } = await scenario();
    let now = Date.now();
    const grant = historyPreview(current, [past], ['pace']).grant(storage, () => now);
    assert.equal(await grant.allowed(current), true);
    if (event === 'revoke') grant.revoke();
    if (event === 'expire') now += lifetime;
    if (event === 'delete') await storage.deleteTrip(past.tripId, past.revision);
    if (event === 'edit' || event === 'target') {
      const source = event === 'edit' ? past : current;
      await storage.saveTrip(updateTrip(source, { title: 'Edited' }), source.revision);
    }
    assert.equal(await grant.allowed(await storage.loadTrip(current.tripId)), false);
    await assert.rejects(grant.suggest(request, [0]));
  }
});

test('missing evidence and unsafe unvisited labels are excluded, including on undated trips', async () => {
  const { current, past } = await scenario();
  past.visitFacts = [];
  past.days[0].visits[2].name = 'https://invalid.example';
  past.pendingVisits[0].name = ['Canary', 'example.invalid'].join('@');
  const preview = historyPreview(current, [past], ['pace', 'activities', 'skipped']);
  assert.deepEqual(Object.keys(preview.summary), ['unvisited']);
  assert.equal(preview.summary.unvisited.length, 2);
  assert.doesNotMatch(JSON.stringify(preview.summary), /example|https/);
  const empty = createTrip({ title: 'No observations', planning: {
    stage: 'Completed', archived: true, notes: '', timeWindow: '',
  } });
  assert.deepEqual(historyPreview(current, [empty], ['pace', 'spending', 'activities', 'skipped']).summary, {});
});

test('unrelated currencies and a current budget cannot supply a cost suggestion', async () => {
  const { current, past, storage } = await scenario();
  const budgeted = updateTrip(current, { budgetMinor: 10000 });
  const other = await storage.saveTrip(pastTrip('Other currency', 'JPY'));
  assert.equal(historyPreview(budgeted, [past], ['spending']).grant(storage).choices.length, 0);
  assert.equal(historyPreview(current, [other], ['spending']).grant(storage).choices.length, 0);
});

test('a confirmed outing generated in Spanish retains its activity theme after changing language', async () => {
  const { current, storage } = await scenario();
  for (const theme of ['art', 'history', 'food', 'nature']) {
    const date = '2030-04-20';
    const source = createTrip({ title: 'Past outing', startDate: date, endDate: date });
    const request = createBriefRequest(source, { brief: theme });
    const reply = offlineBrief(request, key => planner[key]);
    const proposal = proposalFromBrief(source, request, reply, 'local-plan');
    const review = { now: Date.now(), canEdit: true };
    const approved = await approveProposal(source, await previewProposal(source, proposal, review), review);
    const visited = confirmVisit(approved, approved.days[0].visits[0].visitId, { actualDate: date });
    const saved = await storage.saveTrip(setPlanning(visited, { stage: 'Completed' }));
    const preview = historyPreview(current, [saved], ['activities']);
    assert.deepEqual(preview.summary, { activities: [theme] });
    assert.ok(preview.grant(storage).choices[0].reason.endsWith(theme + '.'));
    assert.equal(saved.days[0].visits[0].name, reply.days[0].visits[0].name);
  }
});

test('tied activity counts keep one localized first choice in either source order', async () => {
  const { current, storage, request } = await scenario();
  const sources = [];
  for (const [name, currency] of [['gallery', 'EUR'], ['market', 'JPY']]) {
    const trip = pastTrip('History', currency);
    trip.days[0].visits[0].name = name;
    sources.push(await storage.saveTrip(trip));
  }
  chooseLanguage('es', planner);
  for (const [order, expected] of [[sources, ['art', 'food']], [[...sources].reverse(), ['food', 'art']]]) {
    const preview = historyPreview(current, order, ['pace', 'activities', 'spending']);
    assert.deepEqual(preview.summary.activities, expected);
    const grant = preview.grant(storage);
    const activities = grant.choices.filter(choice => choice.reason.startsWith('The most frequent'));
    assert.equal(activities.length, 1);
    assert.ok(activities[0].reason.endsWith(expected[0] + '.'));
    const output = await grant.suggest(request, grant.choices.map((_, i) => i), t,
      (label, reason) => feedback(label) + '. ' + feedback(reason));
    const result = output.assumptions.map(feedback).join(' ');
    assert.ok(result.includes(planner[expected[0]] + '.'));
    assert.doesNotMatch(result, /\b(art|food|and)\b|to under/);
  }
  chooseLanguage('en', planner);
});
