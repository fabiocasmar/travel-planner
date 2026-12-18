import test from 'node:test';
import assert from 'node:assert/strict';
import { createGrant } from '../src/domain/mcp-grant.mjs';
import { addVisit, createTrip, updateTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { searchRecovery } from '../src/domain/recovery.mjs';
import { bookshop, now } from './recovery-fixture.mjs';

const read = 'get_trip_context';
const preview = 'preview_trip_changes';
const submit = 'submit_trip_proposal';

function source() {
  const trip = createTrip({
    title: 'Private title', currency: 'EUR', budgetMinor: 64646, participants: ['Private traveler'],
    startDate: '2034-06-04', endDate: '2034-06-05',
  });
  return addVisit(trip, trip.days[0].dayId, {
    name: 'Private stop', note: 'Private note', location: 'Private location', city: 'Private city',
    durationMinutes: 30, estimateMinor: 42424, time: '09:00',
  });
}

const invoke = (grant, trip, name, args = {}) => grant.invoke(trip, { name, args });

// Numeric samples can appear inside an opaque identifier by chance. Keep
// raw identifiers in the separate anti-correlation assertions below.
const withoutOpaqueIds = text => text.replace(/"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"/gi, '"alias"');

test('read grants share only consented data and deny cross-trip, writes, preview and revocation retries', async () => {
  const trip = source();
  const grant = createGrant(trip, {});
  const context = await invoke(grant, trip, read);
  assert.equal(context.days.length, 2);
  const text = JSON.stringify(context);
  assert.doesNotMatch(withoutOpaqueIds(text), /Private|64646|42424|2034|09:00/);
  for (const value of [trip.tripId, trip.currentVersionId, trip.days[0].dayId, trip.days[0].visits[0].visitId]) {
    assert.ok(!text.includes(value));
  }
  await assert.rejects(invoke(grant, source(), read));
  await assert.rejects(invoke(grant, trip, read, { tripId: trip.tripId }));
  for (const method of [preview, submit, 'approve', 'undo']) await assert.rejects(invoke(grant, trip, method));
  grant.revoke();
  await assert.rejects(invoke(grant, trip, read));
});

test('only the reviewed proposal can enter the inbox and no tool mutates the plan', async () => {
  const trip = source();
  const before = structuredClone(trip);
  const grant = createGrant(trip, { dates: true, times: true, costs: true, proposals: true });
  const { days, baseRevision } = await invoke(grant, trip, read);
  const { visitId, time, estimateMinor } = days[0].visits[0];
  assert.equal(days[0].date, '2034-06-04');
  assert.equal(time, '09:00');
  assert.equal(estimateMinor, 42424);
  const op = { type: 'moveVisit', visitId, dayId: days[1].dayId };
  const report = await invoke(grant, trip, preview, { baseRevision, operations: [op] });
  assert.doesNotMatch(withoutOpaqueIds(JSON.stringify(report)), /Private|64646|payerId/);
  assert.equal(report.candidates[0].days[1].after[0], visitId);
  for (const change of [
    { ...op, visitId: trip.days[0].visits[0].visitId }, { ...op, dayId: 'foreign' },
    { ...op, confirmed: true }, { type: 'recordExpense' }, { type: 'recoverVisit', candidate: {} },
    { type: 'editVisit', visitId, changes: { note: 'redacted' } },
    { type: 'addVisit', offset: 0, visit: { name: ['Booking', 'ABC1234'].join(': ') } },
    { type: 'addVisit', offset: 0, visit: { name: ['person', 'example.invalid'].join('@') } },
  ]) await assert.rejects(invoke(grant, trip, preview, { baseRevision, operations: [change] }));
  const args = { baseRevision, candidateId: report.candidates[0].candidateId, idempotencyKey: 'retry' };
  await assert.rejects(invoke(grant, trip, submit, { ...args, approve: true }));
  await assert.rejects(invoke(grant, trip, submit, { ...args, candidateId: 'foreign' }));
  await assert.rejects(invoke(grant, { ...trip, revision: trip.revision + 1 }, submit, args));
  await assert.rejects(invoke(grant, { ...trip, factsRevision: trip.factsRevision + 1 }, submit, args));
  await assert.rejects(invoke(grant, updateTrip(trip, { destinations: ['Elsewhere'] }), submit, args));
  assert.deepEqual(await invoke(grant, trip, submit, args), { status: 'pending' });
  assert.deepEqual(await invoke(grant, trip, submit, args), { status: 'pending' });
  assert.ok(grant.pending());
  assert.deepEqual(before, trip);
  grant.revoke();
  assert.equal(grant.pending(), null);
  await assert.rejects(invoke(grant, trip, submit, args));
});

test('missed-visit previews expose only scoped shortest choices and expire with their proposal', async () => {
  const fixture = bookshop();
  fixture.trip.days[2].visits[0].time = '11:50';
  const trip = configureRoute(fixture.trip, {});
  const manual = searchRecovery(trip, fixture.book, { now });
  assert.equal(manual.verified.length, 2);
  let clock = now;
  const grant = createGrant(trip, { proposals: true, times: true, costs: true }, () => clock);
  const context = await invoke(grant, trip, read);
  const request = { baseRevision: context.baseRevision, recovery: { visitId: context.pending[0].visitId } };
  const result = await invoke(grant, trip, preview, request);
  assert.equal(result.candidates.length, 1);
  const [best] = result.candidates;
  assert.equal(best.extraTravelMinutes, manual.verified[0].extraTravelMinutes);
  assert.equal(best.slackMinutes, manual.verified[0].slackMinutes);
  assert.equal(best.deltaMinor, manual.verified[0].forecast.deltaMinor);
  assert.equal(best.nextId, context.days[1].visits[0].visitId);
  assert.doesNotMatch(withoutOpaqueIds(JSON.stringify(result)), /Museum|Bookshop|2034|Café|Square/);
  const args = { baseRevision: request.baseRevision, candidateId: best.candidateId, idempotencyKey: 'recover' };
  for (const item of manual.verified) {
    await assert.rejects(invoke(grant, trip, submit, { ...args, candidateId: item.candidateId }));
  }
  const other = createGrant(trip, { proposals: true }, () => clock);
  const local = await invoke(other, trip, read);
  await assert.rejects(invoke(other, trip, submit, { ...args, baseRevision: local.baseRevision }));
  const noFit = await invoke(grant, trip, preview, {
    ...request, recovery: { ...request.recovery, breakMinutes: 45 },
  });
  assert.equal(noFit.candidates.length, 0);
  await invoke(grant, trip, submit, args);
  assert.equal(grant.pending().operations[0].candidate.candidateId, manual.verified[0].candidateId);
  clock += 20 * 60 * 1000;
  assert.equal(grant.pending(), null);
  await assert.rejects(invoke(grant, trip, submit, args));
});

test('a decision on an expired preview cannot decline a replacement', async () => {
  const trip = source();
  let clock = now;
  const grant = createGrant(trip, { proposals: true }, () => clock);
  const { days, baseRevision } = await invoke(grant, trip, read);
  const op = { type: 'moveVisit', visitId: days[0].visits[0].visitId, dayId: days[1].dayId };
  const send = async idempotencyKey => {
    const { candidates } = await invoke(grant, trip, preview, { baseRevision, operations: [op] });
    const args = { baseRevision, candidateId: candidates[0].candidateId, idempotencyKey };
    await invoke(grant, trip, submit, args);
    return args;
  };
  const first = await send('first');
  const previous = grant.pending();
  clock += 3 * 60 * 1000;
  assert.equal(grant.allowed(previous, trip), false);
  await assert.rejects(invoke(grant, trip, submit, first));
  const next = await send('second');
  grant.decide(previous, 'declined');
  assert.ok(grant.pending());
  grant.decide(grant.pending(), 'declined');
  assert.equal(grant.pending(), null);
  assert.equal((await invoke(grant, trip, submit, next)).status, 'declined');
});

test('a confirmed visit is fixed for the client without exposing its provider record', async () => {
  const { saveReservation } = await import('../src/domain/reservations.mjs');
  const draft = source();
  const [{ dayId, date, visits: [{ visitId }] }] = draft.days;
  const trip = saveReservation(draft, {
    visitId, dayId, date, time: '10:30', timeZone: 'UTC', attendeeIds: [draft.participants[0].id],
    status: 'confirmed', deadline: '', amountMinor: 3900, depositMinor: 0, penaltyMinor: 0,
    feeMinor: 0, providerReference: 'Private record', paymentIds: [],
  });
  // An opaque alias in CI happened to contain the same digits as the
  // private price. Keep the collision reproducible on every run.
  let serial = 0;
  const opaque = index => '00000000-0000-4000-8000-39000000000' + index;
  const grant = createGrant(trip, { proposals: true }, Date.now, () => opaque(++serial));
  const context = await invoke(grant, trip, read);
  const [first, next] = context.days;
  assert.deepEqual(context, {
    baseRevision: opaque(1), access: 'proposal', pending: [],
    days: [
      { dayId: opaque(2), offset: 0, visits: [{ visitId: opaque(3), fixed: true }] },
      { dayId: opaque(4), offset: 1, visits: [] },
    ],
  });
  const outcome = await invoke(grant, trip, preview, {
    baseRevision: context.baseRevision,
    operations: [{ type: 'moveVisit', visitId: first.visits[0].visitId, dayId: next.dayId }],
  });
  assert.equal(outcome.blocked, true);
  assert.deepEqual(outcome.candidates, []);
});
