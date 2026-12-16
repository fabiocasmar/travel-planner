import assert from 'node:assert/strict';
import test from 'node:test';
import { addVisit, createTrip } from '../src/domain/trips.mjs';
import { datedCopy } from '../src/domain/ideas.mjs';
import { approveProposal, previewProposal } from '../src/domain/proposals.mjs';
import { configureRoute, routeLegs, stopRules } from '../src/domain/routes.mjs';
import { createBriefRequest, offlineBrief, proposalFromBrief } from '../src/domain/brief.mjs';

const access = { now: Date.parse('2030-01-01T10:00:00Z'), canEdit: true };
const brief = 'Three relaxed days in Lisbon';

test('a literal brief with no date, destination field, budget or prices enters the standard proposal review', async () => {
  const trip = createTrip({ title: 'Summer' });
  const request = createBriefRequest(trip, { brief });
  assert.equal(request.brief, brief);
  assert.equal(request.days, 3);
  assert.equal(request.destination, 'Lisbon');
  const reply = offlineBrief(request);
  assert.deepEqual(offlineBrief(request), reply);
  assert.deepEqual(reply.days.map(row => row.offset), [0, 1, 2]);
  assert.ok(reply.questions.length);
  assert.match(reply.assumptions.join(' '), /availability/i);
  const proposal = proposalFromBrief(trip, request, reply, 'first-plan');
  const preview = await previewProposal(trip, proposal, access);
  assert.equal(preview.days.length, 3);
  assert.ok(preview.forecast.incomplete);
  assert.equal(preview.forecast.after.forecastMinor, null);
  const approved = await approveProposal(trip, preview, access);
  assert.equal(approved.budgetMinor, null);
  assert.equal(approved.startDate, '');
  assert.deepEqual(approved.expenses, []);
  assert.equal(approved.days[0].visits[0].city, 'Lisbon');
  assert.equal(approved.days[0].visits[0].estimateMinor, null);
  assert.equal(approved.days[0].visits[1].estimateMinor, null);
  assert.ok(routeLegs(approved, approved.days[0])[0].minutes > 0);
  assert.ok(stopRules(approved, approved.days[0].visits[0].visitId).breakMinutes > 0);
  assert.equal(trip.days.length, 0);
});

test('only chosen fields enter the request and unselected preferences never affect the plan', () => {
  const trip = createTrip({
    title: 'Private title', participants: ['Private traveler'],
    planning: { stage: 'Dreaming', timeWindow: '', notes: 'Private note', archived: false },
  });
  const input = { brief: 'Two days in Harbor', preferences: { pace: 'Relaxed', interests: 'Art', meals: 'Private meal' } };
  const none = createBriefRequest(trip, input);
  assert.deepEqual(none.preferences, {});
  const selected = createBriefRequest(trip, { ...input, selected: ['interests'] });
  assert.deepEqual(selected.preferences, { interests: 'Art' });
  assert.doesNotMatch(JSON.stringify(selected), /Private|Relaxed/);
  const plan = offlineBrief(selected);
  assert.match(plan.days[0].visits[0].name, /art/i);
  const other = createBriefRequest(trip, { ...input, preferences: { pace: 'Easy', meals: 'Other' } });
  assert.deepEqual(offlineBrief(none).days, offlineBrief(other).days);
  assert.throws(() => createBriefRequest(trip, { ...input, selected: ['notSelected'] }));
});

test('a conversational less-walking revision keeps locked visits, original draft and meal assumptions', async () => {
  let trip = createTrip({ title: 'Weekend', relativeDays: 2, currency: 'EUR' });
  trip = addVisit(trip, trip.days[0].dayId, { name: 'Museum', time: '10:00', fixed: true, durationMinutes: 45 });
  const before = structuredClone(trip);
  const input = { brief: 'Two days in Porto', mealEstimateMinor: 1100 };
  const request = createBriefRequest(trip, input);
  const original = offlineBrief(request);
  const revisedRequest = createBriefRequest(trip, { ...input, refinement: 'Can we do less walking?' });
  const revised = offlineBrief(revisedRequest);
  assert.ok(revised.days[0].visits[1].walkingMinutes < original.days[0].visits[1].walkingMinutes);
  assert.equal(revised.days[0].visits[1].estimateMinor, 1100);
  assert.equal(revised.currency, 'EUR');
  const proposal = proposalFromBrief(trip, revisedRequest, revised, 'revised');
  const review = await previewProposal(trip, proposal, access);
  assert.deepEqual(trip, before);
  const next = await approveProposal(trip, review, access);
  assert.deepEqual(next.days[0].visits[0], trip.days[0].visits[0]);
  assert.equal(next.days[0].visits.at(-1).mode, 'transit');
  assert.throws(() => proposalFromBrief(next, revisedRequest, revised, 'stale'));
});

test('assistant responses cannot change accounts, lock commitments, invent a payment or escape the request', () => {
  const trip = createTrip({ title: 'New plan' });
  const request = createBriefRequest(trip, { brief });
  const response = offlineBrief(request);
  for (const patch of [
    r => { r.schemaVersion = 99; }, r => { r.requestId = 'other'; },
    r => { r.currency = 'EUR'; }, r => { r.days.pop(); }, r => { r.days[1].offset = 0; },
    r => { r.days[1].visits[0].fixed = true; }, r => { r.days[1].visits[0].note = 'Untrusted'; },
    r => { r.days[2].visits[0].estimateMinor = 10; }, r => { r.operations = [{ type: 'recordExpense' }]; },
  ]) {
    const forged = structuredClone(response);
    patch(forged);
    assert.throws(() => proposalFromBrief(trip, request, forged, 'invalid'));
  }
  assert.throws(() => proposalFromBrief(createTrip({ title: 'Other' }), request, response, 'wrong-trip'));
  assert.throws(() => createBriefRequest(trip, { brief: ' ' }));
});

test('a dated copy remaps meals, breaks and directed estimates without copying approval metadata', async () => {
  let idea = createTrip({ title: 'Weekend', relativeDays: 1, currency: 'EUR' });
  for (const name of ['Garden', 'Café']) {
    idea = addVisit(idea, idea.days[0].dayId, { name, mode: 'walking', estimateMinor: 300 });
  }
  const [first, second] = idea.days[0].visits;
  const dayId = idea.days[0].dayId;
  idea = configureRoute(idea, {
    days: [{ dayId, origin: 'Hotel', startTime: '08:00' }],
    stops: [{ visitId: first.visitId, breakMinutes: 15 }, { visitId: second.visitId, meal: true }],
    legs: [
      { dayId, fromId: null, toId: first.visitId, mode: 'walking', minutes: 10, estimateMinor: 0 },
      { dayId, fromId: first.visitId, toId: second.visitId, mode: 'walking', minutes: 5, estimateMinor: 0 },
    ],
  });
  const copy = await datedCopy(idea, { startDate: '2031-06-01' });
  assert.notEqual(copy.days[0].dayId, dayId);
  const [a, b] = copy.days[0].visits;
  assert.notEqual(a.visitId, first.visitId);
  assert.equal(stopRules(copy, a.visitId).breakMinutes, 15);
  assert.equal(stopRules(copy, b.visitId).meal, true);
  assert.deepEqual(routeLegs(copy, copy.days[0]).map(leg => leg.minutes), [10, 5]);
  assert.doesNotMatch(JSON.stringify(copy.routeData), new RegExp([first.visitId, second.visitId, dayId].join('|')));
  assert.equal(copy.proposalUndo, undefined);
});

test('a long brief asks for fewer days before building an oversized review', () => {
  const trip = createTrip({ title: 'Extended leave' });
  const request = createBriefRequest(trip, { brief: 'Slow travel', days: 101 });
  assert.throws(() => offlineBrief(request), /shorter/i);
});
