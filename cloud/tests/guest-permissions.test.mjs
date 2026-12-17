import test from 'node:test';
import assert from 'node:assert/strict';
import { guestPermissions } from '../access.mjs';
import { canUseReservationTiming, sharedView } from '../plans.mjs';

test('guest permission choices require exactly two explicit booleans and default to a private itinerary', () => {
  const none = { spending: false, reservations: false };
  assert.deepEqual(guestPermissions(), none);
  for (const value of [null, {}, [], 1, 'editor', { spending: true }, { reservations: true },
    { ...none, spending: 1 }, { ...none, reservations: 'true' }, { ...none, privateNotes: true }]) {
    assert.throws(() => guestPermissions(value), TypeError);
  }
  const granted = { spending: true, reservations: true };
  assert.deepEqual(guestPermissions(granted), granted);
  assert.notEqual(guestPermissions(granted), granted);
});

for (const spending of [false, true]) for (const reservations of [false, true]) {
  test('guest field allowlist with spending ' + spending + ' and reservations ' + reservations, () => {
    const trip = {
      tripId: 'plan', title: 'Town', currency: 'EUR', planning: { notes: 'Private' }, budgetMinor: 500,
      days: [{ dayId: 'day', visits: [{ visitId: 'visit', name: 'Pier', note: 'Private note' }] }],
      participants: [{ id: 'paying', name: ['Private', 'example.invalid'].join('@'), budgetMinor: 9124 }],
      expenses: [{ dayId: 'day', expenseId: 'paid', description: 'Ticket', amountMinor: 300,
        payerId: 'paying', budgetOwnerId: 'paying' }],
      reservations: [{ dayId: 'day', visitId: 'visit', time: '10:30', status: 'confirmed',
        amountMinor: 1275, providerReference: 'Private reference', attendeeIds: ['Private guest'], refunds: [] }],
      visitFacts: [{ visitId: 'visit', actualDate: '2032-02-29', note: 'Private reflection' }],
    };
    for (const role of ['viewer', 'editor']) {
      const view = sharedView(trip, role, { spending, reservations });
      assert.equal(view.days[0].visits[0].name, 'Pier');
      assert.equal(Object.hasOwn(view, 'currency'), spending);
      assert.equal(Object.hasOwn(view, 'expenses'), spending);
      assert.equal(Object.hasOwn(view, 'reservations'), reservations);
      assert.equal(view.days[0].visits[0].fixed, reservations);
      assert.doesNotMatch(JSON.stringify(view), /Private|example.invalid|providerReference|notes?|budgetMinor|refunds|attendeeIds|1275/);
      assert.equal(Object.hasOwn(view, 'travelers'), spending);
      assert.equal(Object.hasOwn(view, 'spending'), spending);
      if (!spending) assert.doesNotMatch(JSON.stringify(view), /paying|payerId|allocations|beneficiaryIds|spentMinor/);
      if (reservations) assert.equal(view.reservations[0].time, '10:30');
      if (spending) assert.equal(view.expenses[0].description, 'Ticket');
    }
  });
}

test('only confirmed reservation timing restricts delay and delegated proposals', () => {
  const canceled = { status: 'canceled' };
  const confirmed = { status: 'confirmed' };
  for (const reservations of [undefined, [], [canceled], [canceled, canceled]]) {
    assert.equal(canUseReservationTiming({ reservations }, false), true);
  }
  for (const reservations of [[confirmed], [canceled, confirmed], [confirmed, canceled]]) {
    assert.equal(canUseReservationTiming({ reservations }, false), false);
    assert.equal(canUseReservationTiming({ reservations }, true), true);
  }
});
