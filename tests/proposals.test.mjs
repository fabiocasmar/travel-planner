import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProposal, previewProposal, approveProposal, undoProposal } from '../src/domain/proposals.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, pendingVisits, upcomingVisits } from '../src/domain/visits.mjs';
import { searchRecovery } from '../src/domain/recovery.mjs';
import { bookshop, now } from './recovery-fixture.mjs';
import { configureRoute } from '../src/domain/routes.mjs';

const access = { now, canEdit: true };
function plan() {
  let trip = createTrip({
    title: 'Week off', startDate: '2035-05-01', endDate: '2035-05-02',
    participants: ['Private traveler', 'Companion'], currency: 'EUR', budgetMinor: 5000,
  });
  const [a, b] = trip.days;
  trip = addVisit(trip, a.dayId, { name: 'Walk', estimateMinor: 100, note: 'Private note', durationMinutes: 30 });
  trip = addVisit(trip, b.dayId, { name: 'Hall', fixed: true, time: '14:00', durationMinutes: 30, estimateMinor: 0 });
  const [walk] = trip.days[0].visits;
  const [hall] = trip.days[1].visits;
  trip = configureRoute(trip, {
    days: [a, b].map(day => ({ dayId: day.dayId, startTime: '10:00', timeZone: 'UTC' })),
    stops: [{ visitId: walk.visitId, alwaysOpen: true }],
    legs: [{ dayId: b.dayId, fromId: hall.visitId, toId: walk.visitId, mode: 'walking', minutes: 15, estimateMinor: 0 }],
  });
  const move = { type: 'moveVisit', visitId: walk.visitId, dayId: b.dayId };
  const payment = {
    type: 'recordExpense', dayId: a.dayId, description: 'Lunch', amountMinor: 500,
    payerId: trip.participants[1].id, budgetOwnerId: trip.participants[0].id, date: a.date,
  };
  return { trip, a, b, walk, hall, move, payment };
}

test('a rainy-day preview uses the shared route/forecast without leaking identities or writing', async () => {
  const { trip, walk, hall, move } = plan();
  const original = structuredClone(trip);
  const operations = [move, { type: 'editVisit', visitId: walk.visitId, changes: { estimateMinor: 300, meal: true } }];
  const proposal = makeProposal(trip, operations, 'rain');
  move.visitId = hall.visitId;
  assert.throws(() => { proposal.operations[0].dayId = 'other'; });
  const preview = await previewProposal(trip, proposal, access);
  assert.equal(preview.days.length, 2);
  assert.equal(preview.days[0].before.visits[0].name, 'Walk');
  assert.deepEqual(preview.days[0].after.order, []);
  assert.deepEqual(preview.days[1].after.order, [hall.visitId, walk.visitId]);
  assert.equal(preview.days[1].after.timeline[0].fixed, true);
  assert.equal(preview.days[1].after.travelMinutes, 15);
  assert.equal(preview.forecast.deltaMinor, 200);
  assert.doesNotMatch(JSON.stringify(preview), /Private traveler|Private note|Companion/);
  assert.deepEqual(trip, original);
  const next = await approveProposal(trip, preview, access);
  assert.notEqual(next.currentVersionId, trip.currentVersionId);
  assert.equal(next.routeRevision, trip.routeRevision + 1);
  assert.equal(next.factsRevision, trip.factsRevision);
  assert.equal(next.proposalUndo.parentVersionId, trip.currentVersionId);
  assert.equal(next.routeData.stops.find(s => s.visitId === walk.visitId).meal, true);
  assert.deepEqual(next.expenses, []);
  assert.equal(next.days[1].visits[1].note, 'Private note');
  assert.equal(await approveProposal(next, preview, access), next);
  assert.equal((await previewProposal(next, proposal, access)).replayed, true);
  await assert.rejects(approveProposal(next, preview, { ...access, canEdit: false }));
  await assert.rejects(previewProposal(next, { ...proposal, operations: [proposal.operations[0]] }, access), /key/i);
});

test('fixed stops remain explicit blockers, malformed or foreign operations never apply partially', async () => {
  const { trip, hall, move, walk, payment } = plan();
  const review = await previewProposal(trip, makeProposal(trip, [
    { type: 'postponeVisit', visitId: hall.visitId },
  ], 'fixed'), access);
  assert.match(review.blockers.join(' '), /fixed/i);
  await assert.rejects(approveProposal(trip, review, access));
  const proposal = makeProposal(trip, [move], 'change');
  for (const op of [
    { type: 'completeVisit', visitId: walk.visitId }, { type: 'deleteExpense' },
    { ...move, visitId: 'unknown' }, { ...move, dayId: 'foreign' }, { ...move, traveler: 'bad' },
    { type: 'editVisit', visitId: walk.visitId, changes: { note: 'private' } },
    { type: 'editVisit', visitId: walk.visitId, changes: { fixed: false } },
    { type: 'addVisit', offset: 0, visit: { name: 'Place', profile: {} } },
    payment,
  ]) {
    await assert.rejects(previewProposal(trip, { ...proposal, operations: [move, op] }, access));
  }
  for (const change of [{ tripId: 'other' }, { schemaVersion: 2 }, { unknown: 1 }]) {
    await assert.rejects(previewProposal(trip, { ...proposal, ...change }, access));
  }
  const valid = await previewProposal(trip, proposal, access);
  await assert.rejects(approveProposal(trip, valid, { now, canEdit: false }));
  await assert.rejects(approveProposal(editVisit(trip, walk.visitId, { time: '10:15' }), valid, access));
  await assert.rejects(approveProposal(confirmVisit(trip, walk.visitId, { actualDate: trip.startDate }), valid, access));
  await assert.rejects(approveProposal(trip, { ...valid, days: [] }, access));
});

test('approval undo restores venue data after reload and overlays later payments and confirmed visits', async () => {
  const { trip, move, walk, b } = plan();
  const proposal = makeProposal(trip, [move, {
    type: 'editVisit', visitId: walk.visitId, changes: { name: 'Café', location: 'New address' },
  }], 'venue');
  const preview = await previewProposal(trip, proposal, access);
  assert.ok(preview.warnings.length);
  const next = await approveProposal(trip, preview, access);
  assert.equal(next.routeData.legs.length, 0);
  const confirmed = confirmVisit(next, walk.visitId, { actualDate: b.date, note: 'Visited' });
  const paid = addExpense(confirmed, b.dayId, { description: 'Snack', amountMinor: 80, plannedItemId: walk.visitId });
  const reloaded = fromBackup(JSON.parse(JSON.stringify(toBackup(paid))));
  assert.throws(() => undoProposal(reloaded, { canEdit: false }));
  const undone = undoProposal(reloaded, access);
  assert.deepEqual(undone.routeData, trip.routeData);
  assert.deepEqual(undone.days, trip.days);
  assert.deepEqual(undone.expenses, paid.expenses);
  assert.deepEqual(undone.visitFacts, confirmed.visitFacts);
  assert.deepEqual(upcomingVisits(undone, undone.days[0]), []);
  assert.equal(undone.routeRevision, next.routeRevision + 1);
  assert.equal(await approveProposal(undone, preview, access), undone);
  assert.throws(() => undoProposal(editVisit(next, walk.visitId, { note: 'New' }), access));
  assert.throws(() => undoProposal(undone, access));
  const tampered = toBackup(next);
  tampered.trip.proposalUndo.previous.expenses = [];
  assert.throws(() => fromBackup(tampered));
});

test('expense review flags duplicates, requires a separate confirmation and rejects stale amounts', async () => {
  const { trip, payment, a } = plan();
  const paid = addExpense(trip, a.dayId, payment);
  const proposal = makeProposal(paid, [payment], 'lunch');
  const preview = await previewProposal(paid, proposal, access);
  assert.deepEqual(preview.expense.duplicates, [paid.expenses[0].expenseId]);
  assert.equal(preview.expense.amountMinor, 500);
  assert.equal(preview.expense.currency, 'EUR');
  assert.equal(preview.expense.payerId, payment.payerId);
  assert.equal(preview.expense.budgetOwnerId, payment.budgetOwnerId);
  await assert.rejects(approveProposal(paid, preview, access), /confirm/i);
  const approve = { ...access, confirmExpense: true };
  const next = await approveProposal(paid, preview, approve);
  assert.equal(next.expenses.length, 2);
  assert.equal(next.routeRevision, paid.routeRevision);
  assert.equal(await approveProposal(next, preview, access), next);
  await assert.rejects(approveProposal(addExpense(paid, a.dayId, payment), preview, approve));
});

test('a first plan can extend undated days and add visits with unknown prices and a protected break', async () => {
  const trip = createTrip({ title: 'Later' });
  const proposal = makeProposal(trip, [
    { type: 'extendDays', count: 3 },
    { type: 'addVisit', offset: 2, visit: { name: 'Park', durationMinutes: 25, breakMinutes: 10 } },
  ], 'brief');
  const preview = await previewProposal(trip, proposal, access);
  assert.equal(preview.days.length, 3);
  assert.equal(preview.days[2].before, null);
  assert.ok(preview.warnings.length);
  assert.deepEqual(await previewProposal(trip, proposal, access), preview);
  const next = await approveProposal(trip, preview, access);
  assert.equal(next.days[2].date, '');
  assert.equal(next.days[2].visits[0].estimateMinor, null);
  assert.equal(next.routeData.stops[0].breakMinutes, 10);
  assert.equal(next.days[2].visits[0].visitId, preview.days[2].after.visits[0].visitId);
  assert.deepEqual(undoProposal(next, access).days, []);
});

test('undo retains a reference when a newly added visit has already been paid', async () => {
  const { trip, a } = plan();
  const proposal = makeProposal(trip, [{ type: 'addVisit', offset: 0, visit: { name: 'Library' } }], 'add');
  const next = await approveProposal(trip, await previewProposal(trip, proposal, access), access);
  const visitId = next.days[0].visits.at(-1).visitId;
  const paid = addExpense(next, a.dayId, { description: 'Books', amountMinor: 30, plannedItemId: visitId });
  const undone = undoProposal(paid, access);
  assert.deepEqual(undone.expenses, paid.expenses);
  assert.equal(pendingVisits(undone)[0].visitId, visitId);
});

test('manual and chat recovery recheck time, forecast, adjustment consent and exact retries', async () => {
  const { trip, book, cafe } = bookshop({ flexible: true });
  const [candidate] = searchRecovery(trip, book, { now, breakMinutes: 10 }).adjustments;
  const proposal = makeProposal(trip, [{ type: 'recoverVisit', candidate }], 'recover');
  const preview = await previewProposal(trip, proposal, access);
  assert.equal(preview.adjustment.visitId, cafe);
  assert.equal(preview.forecast.deltaMinor, 2300);
  await assert.rejects(approveProposal(trip, preview, access), /confirm/i);
  const approve = { ...access, confirmAdjustment: true };
  await assert.rejects(approveProposal(trip, preview, { ...approve, now: Date.parse('2034-06-02T09:16:00Z') }));
  const next = await approveProposal(trip, preview, approve);
  assert.deepEqual(pendingVisits(next), []);
  assert.equal(next.days[1].visits[0].durationMinutes, 25);
  assert.equal(await approveProposal(next, preview, access), next);
  const undone = undoProposal(next, access);
  assert.equal(undone.days[1].visits[0].durationMinutes, 30);
  assert.equal(pendingVisits(undone)[0].visitId, book);
});

test('a proposed incoming transfer links adjacent visits with stable IDs and a separate fare', async () => {
  const trip = createTrip({ title: 'Later', currency: 'EUR' });
  const add = visit => ({ type: 'addVisit', offset: 0, visit });
  const start = { type: 'extendDays', count: 1 };
  const first = add({ name: 'Bridge', durationMinutes: 10, estimateMinor: 0 });
  const second = { name: 'Garden', mode: 'transit', travelMinutes: 18, walkingMinutes: 3, fareMinor: 200, estimateMinor: 350 };
  const proposal = makeProposal(trip, [start, first, add(second)], 'leg');
  const preview = await previewProposal(trip, proposal, access);
  assert.equal(preview.forecast.after.forecastMinor, 550);
  assert.equal(preview.days[0].after.legs[0].minutes, 18);
  const approved = await approveProposal(trip, JSON.parse(JSON.stringify(preview)), access);
  const [a, b] = approved.days[0].visits;
  assert.equal(approved.routeData.legs[0].fromId, a.visitId);
  assert.equal(approved.routeData.legs[0].toId, b.visitId);
  assert.equal(approved.routeData.legs[0].estimateMinor, 200);
  await assert.rejects(previewProposal(trip, { ...proposal, operations: [start, add(second)] }, access));
  for (const invalid of [
    { travelMinutes: -1 }, { travelMinutes: '18' }, { walkingMinutes: 19 }, { fareMinor: 0.5 },
    { mode: 'unknown' }, { mode: 'walking', walkingMinutes: 5 }, { fromId: 'other' },
  ]) {
    const changed = { ...proposal, operations: [start, first, add({ ...second, ...invalid })] };
    await assert.rejects(previewProposal(trip, changed, access));
  }
});

test('older visits with no timing fields remain reviewable after a JSON round trip', async () => {
  const { trip, move } = plan();
  delete trip.days[0].visits[0].durationMinutes;
  const review = await previewProposal(trip, makeProposal(trip, [move], 'legacy'), access);
  const result = await approveProposal(trip, JSON.parse(JSON.stringify(review)), access);
  assert.equal(result.days[1].visits.length, 2);
});

test('malformed history cannot inject a different stop or change a fixed visit on undo', async () => {
  const { trip, move } = plan();
  const review = await previewProposal(trip, makeProposal(trip, [move], 'guard'), access);
  const approved = await approveProposal(trip, review, access);
  for (const mutate of [
    prior => { prior.days[1].visits[0].name = 'Unexpected replacement'; },
    prior => { prior.days[0].visits[0].placeId = 'Foreign'; },
    prior => { prior.days[1].visits[0].fixed = false; },
  ]) {
    const backup = toBackup(approved);
    mutate(backup.trip.proposalUndo.previous);
    assert.throws(() => fromBackup(backup));
  }
});

test('a reviewed payment cannot apply after its payer has been renamed in another tab', async () => {
  const { trip, payment } = plan();
  const proposal = makeProposal(trip, [payment], 'one-payment');
  const preview = await previewProposal(trip, proposal, access);
  const latest = structuredClone(trip);
  latest.revision++;
  latest.participants[0].name = 'Changed';
  await assert.rejects(approveProposal(latest, preview, { ...access, confirmExpense: true }), /impact|changed/i);
});

test('oversized proposals fail before expanding their itinerary', () => {
  const { trip, move } = plan();
  assert.throws(() => makeProposal(trip, Array(1000).fill(move), 'oversized'));
  assert.throws(() => makeProposal(trip, [{ type: 'extendDays', count: 30000 }], 'horizon'));
});
