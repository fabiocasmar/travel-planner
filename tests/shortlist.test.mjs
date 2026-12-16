import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrip } from '../src/domain/trips.mjs';
import {
  assessCandidate, changeStatus, createRequest, emptyShortlist, importSuggestions, savedCandidates,
  setRequest, upsertCandidate, validateShortlist,
} from '../src/domain/shortlist.mjs';

const trip = createTrip({
  title: 'Private idea', currency: 'EUR', budgetMinor: 100000, participants: ['Private name'],
  planning: { stage: 'Dreaming', notes: 'Private note', timeWindow: 'Late summer', archived: false },
});
const source = { source: 'https://source.example.invalid/fares', checkedOn: '2020-01-01', reviewed: true };
const option = {
  destination: 'Harbor', window: 'Late summer', departure: 'Port', interests: 'Art, walks',
  accessibility: 'Ramps', transport: 'Train', pace: 'Easy', currency: 'EUR', estimateMinor: 85000,
  overnight: 'no', stepFree: 'yes', seasonal: 'Long evenings', restrictions: 'Limited service', tradeoff: 'Longer journey',
};
const restricted = () => createRequest(trip, {
  brief: 'A quiet break', selected: ['budget', 'window'],
  rules: { noOvernight: true, stepFree: true, withinBudget: true },
});
const list = () => setRequest(emptyShortlist(trip.tripId), restricted());

test('a destination-free brief shares only the explicitly selected trip fields', () => {
  const preferences = { departureCity: 'Port', pace: 'Easy', accessibility: 'Private access needs', familySuggestions: true };
  const request = createRequest(trip, { brief: 'Museums', preferences, selected: ['departureCity', 'pace'] });
  assert.deepEqual(request.preferences, { departureCity: 'Port', pace: 'Easy' });
  assert.equal(request.budget, null);
  assert.equal(request.window, '');
  assert.doesNotMatch(JSON.stringify(request), /Private|summer|EUR|family|tripId/);
  assert.throws(() => createRequest(trip, { preferences, selected: ['familySuggestions'] }));
  assert.throws(() => createRequest(trip, { rules: { withinBudget: true } }), /budget/i);
  assert.throws(() => createRequest(trip, { selected: ['pace'] }));
  assert.deepEqual(restricted().budget, { currency: 'EUR', limitMinor: 100000 });
});

test('strict rules block incompatible or unconfirmed offers and are rechecked after saving', () => {
  const loose = emptyShortlist(trip.tripId);
  const tentative = upsertCandidate(loose, option);
  const id = tentative.candidates[0].candidateId;
  const saved = changeStatus(tentative, id, 'saved');
  assert.equal(savedCandidates(saved).length, 1);
  const tighter = setRequest(saved, restricted());
  assert.deepEqual(savedCandidates(tighter), []);
  for (const patch of [
    { overnight: 'yes' }, { overnight: 'unknown' }, { stepFree: 'no' }, { stepFree: 'unknown' },
    { estimateMinor: null }, { estimateMinor: 100001 }, { currency: 'JPY' }, { reviewed: false },
  ]) {
    const data = upsertCandidate(list(), { ...option, ...source, ...patch });
    const item = data.candidates[0];
    assert.ok(assessCandidate(data.request, item).blockers.length > 0);
    assert.throws(() => changeStatus(data, item.candidateId, 'saved'));
  }
  const checked = upsertCandidate(tighter, { ...source, ...option }, id);
  const item = checked.candidates[0];
  assert.equal(assessCandidate(checked.request, item).remainingMinor, 15000);
  assert.deepEqual(savedCandidates(changeStatus(checked, id, 'saved')).map(c => c.destination), ['Harbor']);
  assert.equal(saved.candidates[0].reviewed, false);
});

test('suggestions are scoped, unconfirmed and cannot relax rules, add actions or alter a trip', () => {
  const before = structuredClone(trip);
  const start = list();
  const response = {
    schemaVersion: 1, kind: 'destination-options', requestId: start.request.requestId,
    candidates: [option, { destination: 'Bayside', window: 'Spring' }],
  };
  const imported = importSuggestions(start, response);
  assert.equal(imported.candidates.length, 2);
  assert.ok(imported.candidates.every(c => c.status === 'considering' && !c.reviewed));
  const dismissed = changeStatus(imported, imported.candidates[1].candidateId, 'dismissed');
  assert.equal(dismissed.candidates[0].status, 'considering');
  assert.equal(dismissed.candidates[1].status, 'dismissed');
  assert.deepEqual(savedCandidates(dismissed), []);
  assert.deepEqual(trip, before);
  assert.equal(start.candidates.length, 0);
  for (const patch of [
    { requestId: 'other' }, { schemaVersion: 9 }, { kind: 'payment' }, { rules: {} },
    { candidates: [] }, { candidates: [option, option] },
    { candidates: [{ ...option, ...source }] }, { candidates: [{ ...option, operations: [] }] },
  ]) assert.throws(() => importSuggestions(start, { ...response, ...patch }));
  const changed = setRequest(start, restricted());
  assert.throws(() => importSuggestions(changed, response));
});

test('storage validation rejects false source claims, unsafe links and unsupported fields', () => {
  const good = upsertCandidate(list(), { ...option, ...source });
  assert.deepEqual(validateShortlist(structuredClone(good)), good);
  for (const patch of [
    { source: 'javascript:invalid' }, { source: 'https://source.example.invalid/?private=value' },
    { source: '' }, { checkedOn: '' }, { checkedOn: '2021-02-29' }, { checkedOn: '9999-01-01' },
    { estimateMinor: -1 }, { estimateMinor: 1.1 }, { estimateMinor: 15, currency: '' },
    { unknown: true }, { status: 'paid' }, { overnight: 'maybe' },
  ]) {
    const invalid = structuredClone(good);
    Object.assign(invalid.candidates[0], patch);
    assert.throws(() => validateShortlist(invalid));
  }
});

test('free-form must-haves require an explicit traveler check for each request', () => {
  const request = () => createRequest(trip, { rules: { additional: 'Direct rail only' } });
  const original = setRequest(emptyShortlist(trip.tripId), request());
  const draft = upsertCandidate(original, option);
  const id = draft.candidates[0].candidateId;
  assert.throws(() => changeStatus(draft, id, 'saved'));
  const reviewed = upsertCandidate(draft, { ...option, ...source, meetsAdditional: true }, id);
  const saved = changeStatus(reviewed, id, 'saved');
  assert.equal(savedCandidates(saved).length, 1);
  assert.equal(savedCandidates(setRequest(saved, request())).length, 0);
  assert.throws(() => upsertCandidate(original, { ...option, meetsAdditional: true }));
});

test('zero is a known estimate and saved candidates are detached from the list', () => {
  const request = createRequest({ currency: 'JPY', budgetMinor: 0 }, {
    selected: ['budget'], rules: { withinBudget: true },
  });
  const original = setRequest(emptyShortlist(trip.tripId), request);
  const draft = upsertCandidate(original, { ...source, destination: 'Town', estimateMinor: 0, currency: 'JPY' });
  const item = draft.candidates[0];
  assert.deepEqual(assessCandidate(request, item), { blockers: [], remainingMinor: 0 });
  const saved = changeStatus(draft, item.candidateId, 'saved');
  const copy = savedCandidates(saved);
  copy[0].estimateMinor = 123;
  assert.equal(savedCandidates(saved)[0].estimateMinor, 0);
  const tampered = structuredClone(saved);
  tampered.request.preferences.familySuggestions = true;
  assert.throws(() => validateShortlist(tampered));
  assert.throws(() => upsertCandidate(original, { ...source, destination: 'Town', source: 'https:invalid' }));
});
