import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { archiveFor } from '../cloud/rehearsal/archive.mjs';
import { addExpense, createTrip, toBackup } from '../src/domain/trips.mjs';

const { capture, unpack } = await archiveFor(path => new URL('../' + path, import.meta.url));

function library() {
  const first = createTrip({ title: 'Harbor', startDate: '2038-03-05', endDate: '2038-03-05', currency: 'EUR' });
  const paid = addExpense(first, first.days[0].dayId, { description: 'Lunch', amountMinor: 1200 });
  return [{ ...paid, revision: 3 }, { ...createTrip({ title: 'Market' }), revision: 2 }];
}

const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

test('the private fixture archive binds the ordered ticket to every current owner record', () => {
  const trips = library();
  const before = structuredClone(trips);
  const { bytes, ticket } = capture(trips);
  assert.equal(ticket.sha256, checksum(bytes));
  assert.deepEqual(ticket.records, trips.map(({ tripId, revision }) => ({ tripId, revision })));
  assert.deepEqual(JSON.parse(bytes).trips, trips.map(toBackup));
  const copies = unpack(bytes, ticket);
  assert.deepEqual(copies, trips.map(trip => ({ ...trip, revision: 0 })));
  copies[0].expenses.length = 0;
  assert.deepEqual(trips, before);
  assert.equal(unpack(bytes, ticket)[0].expenses.length, 1);
});

test('corrupt or incomplete owner data fails before a partial restore can begin', () => {
  const { bytes, ticket } = capture(library());
  for (const data of [bytes.slice(0, -3), bytes.replace('Market', 'Wrong'), '{}', '', 'x'.repeat(1000001)]) {
    assert.throws(() => unpack(data, ticket), /archive/);
  }
  assert.throws(() => unpack(bytes, { ...ticket, records: ticket.records.reverse() }), /archive/);
});

test('a matching digest does not authorize unsupported schemas, extra access data, missing trips or invalid amounts', () => {
  const { bytes, ticket } = capture(library());
  for (const change of [
    payload => { payload.kind = 'database'; },
    payload => { payload.schemaVersion++; },
    payload => { payload.trips.at(-1).schemaVersion++; },
    payload => payload.trips.pop(),
    payload => { payload.trips[1] = payload.trips[0]; },
    payload => { payload.trips[0].trip.revision++; },
    payload => { payload.trips[1].trip.title = ''; },
    payload => { payload.trips[0].trip.expenses[0].amountMinor = 1.5; },
    payload => { payload.trips[0].trip.members = ['editor']; },
    payload => { payload.invitations = []; },
  ]) {
    const payload = JSON.parse(bytes);
    change(payload);
    const altered = JSON.stringify(payload);
    assert.throws(() => unpack(altered, { ...ticket, sha256: checksum(altered) }));
  }
});

test('only a bounded collection of unique, saved trips can become a rehearsal ticket', () => {
  const [first, last] = library();
  for (const input of [[], [first, first], [first, { ...last, revision: 0 }], [first, { ...last, revision: Number.MAX_SAFE_INTEGER }]]) {
    assert.throws(() => capture(input));
  }
});

test('a checksum cannot authorize private reference text excluded by the owner backup format', async () => {
  const { addVisit } = await import('../src/domain/trips.mjs');
  const { saveReservation } = await import('../src/domain/reservations.mjs');
  const [source] = library();
  const [{ dayId, date }] = source.days;
  const visit = addVisit(source, dayId, { name: 'Pier', time: '09:00', timeZone: 'UTC' });
  const withVisit = saveReservation(visit, {
    dayId, date, visitId: visit.days[0].visits[0].visitId, status: 'confirmed', time: '09:00', timeZone: 'UTC',
    deadline: '', amountMinor: 0, depositMinor: 0, penaltyMinor: 0, feeMinor: 0, providerReference: 'Excluded text',
    cancellationPlanned: true, paymentIds: [], attendeeIds: [source.participants[0].id],
  });
  const { bytes, ticket } = capture([withVisit]);
  assert.ok(!bytes.includes('Excluded text') && !bytes.includes('cancellationPlanned'));
  const modified = JSON.parse(bytes);
  modified.trips[0].trip.reservations[0].providerReference = 'Altered text';
  const altered = JSON.stringify(modified);
  assert.throws(() => unpack(altered, { ...ticket, sha256: checksum(altered) }), /archive/);
});
