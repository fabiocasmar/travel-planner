import test from 'node:test';
import assert from 'node:assert/strict';
import { setCommitment, setForecastSettings } from '../../src/domain/forecast.mjs';
import { groupBalances, ledgerSummary, recordSettlement, reverseSettlement } from '../../src/domain/ledger.mjs';
import { recordRefund, saveReservation } from '../../src/domain/reservations.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { addExpense, addVisit, createTrip, validateTrip } from '../../src/domain/trips.mjs';
import { joinTrip, splitTrip } from '../records.mjs';
import { sharedView } from '../plans.mjs';

function outing() {
  const trip = createTrip({ title: 'Seaside', currency: 'EUR', participants: ['Kay', 'Sam'],
    startDate: '2036-03-07', endDate: '2036-03-07' });
  const [day] = trip.days;
  const [payer, other] = trip.participants;
  const plan = addVisit(trip, day.dayId, { name: 'Museum', time: '11:00', timeZone: 'UTC',
    mode: 'walking', durationMinutes: 60, estimateMinor: 10000 });
  return addExpense(plan, day.dayId, {
    description: 'Admission', amountMinor: 10000, payerId: payer.id, reimburse: true, isDeposit: true,
    plannedItemId: plan.days[0].visits[0].visitId,
    allocations: [{ budgetOwnerId: payer.id, amountMinor: 2500 }, { budgetOwnerId: other.id, amountMinor: 7500 }],
  });
}

const view = (trip, reservations = false) => sharedView(trip, 'editor', { spending: true, reservations });

test('ordinary shared payments agree with the private ledger, including reimbursements and the shared fund', () => {
  const source = outing();
  const trip = addExpense(source, source.days[0].dayId, { description: 'Lunch', amountMinor: 315,
    payerId: 'shared-fund', budgetOwnerId: 'shared-fund' });
  const ledger = ledgerSummary(trip);
  const { spending, expenses } = view(trip);
  assert.equal(spending.paidMinor, ledger.spentMinor);
  assert.equal(spending.knownMinor, ledger.spentMinor);
  assert.equal(spending.sharedPaidMinor, 315);
  assert.equal(spending.sharedSpentMinor, ledger.sharedSpentMinor);
  assert.deepEqual(spending.accounts, ledger.participants.map(({ id, paidMinor, spentMinor }) =>
    ({ id, paidMinor, spentMinor })));
  assert.deepEqual(spending.debts, ledger.debts);
  assert.equal(spending.debts[0].amountMinor, 7500);
  assert.equal(spending.paidMinor, expenses.reduce((sum, item) => sum + item.amountMinor, 0));
});

test('private refunds never change shared payments, allocations, accounts, debts or forecasts', () => {
  const trip = outing();
  const [{ dayId, date, visits: [{ visitId }] }] = trip.days;
  const [{ expenseId }] = trip.expenses;
  const booked = saveReservation(trip, {
    dayId, date, visitId, status: 'confirmed', time: '11:00', timeZone: 'UTC', deadline: '',
    amountMinor: 15000, depositMinor: 10000, penaltyMinor: 0, feeMinor: 0, providerReference: 'Private',
    paymentIds: [expenseId], attendeeIds: trip.participants.map(person => person.id),
  });
  const refunded = recordRefund(booked, booked.reservations[0].reservationId, { expenseId, date, amountMinor: 4000 });
  assert.equal(ledgerSummary(refunded).spentMinor, 6000);
  for (const reservations of [false, true]) {
    const before = view(booked, reservations);
    const after = view(refunded, reservations);
    assert.deepEqual(after, before);
    assert.equal(after.spending.paidMinor, 10000);
    assert.equal(after.spending.knownMinor, 10000);
    assert.equal(after.spending.debts[0].amountMinor, 7500);
    assert.equal(after.expenses[0].allocations.reduce((sum, part) => sum + part.amountMinor, 0), after.spending.paidMinor);
    assert.equal(after.spending.accounts.reduce((sum, row) => sum + row.spentMinor, 0), after.spending.paidMinor);
    assert.doesNotMatch(JSON.stringify(after), /refund|Private|providerReference|:4000\b|:6000\b/);
  }
  assert.deepEqual(view(refunded), view(trip));
  assert.deepEqual(sharedView(refunded, 'owner', {}).spending, view(refunded).spending);
});

test('shared forecasts ignore private cash, deadlines, closed days and manual commitments', () => {
  const trip = outing();
  const [{ dayId, date, visits: [{ visitId }] }] = trip.days;
  const route = configureRoute(trip, {
    days: [{ dayId, origin: 'Pier', timeZone: 'UTC', startTime: '09:30' }],
    legs: [{ dayId, fromId: null, toId: visitId, minutes: 20, mode: 'walking', estimateMinor: 350 }],
  });
  const baseline = view(route);
  assert.equal(baseline.spending.knownMinor, 10350);
  const settings = setForecastSettings(route, {
    bufferMinor: 4700, cashAvailableMinor: 812345, cutoffDate: date, closedDayIds: [dayId],
  });
  const privatePlan = setCommitment(settings, { kind: 'manual', itemId: 'personal', dayId,
    label: 'Personal extra', remainingMinor: 9200, released: false });
  assert.deepEqual(view(validateTrip(privatePlan)), baseline);
  const unknown = addVisit(trip, dayId, { name: 'Walk' });
  assert.equal(view(unknown).spending.incomplete, true);
  assert.deepEqual(view(setForecastSettings(unknown, { closedDayIds: [dayId] })), view(unknown));
});

test('settlement records round-trip independently and are excluded from every guest projection', () => {
  const trip = outing();
  const [entry] = groupBalances(trip).plan;
  const saved = recordSettlement(trip, { ...entry, settlementId: 'private-record', currency: trip.currency });
  const reversed = reverseSettlement(saved, 'private-record');
  for (const value of [trip, saved, reversed]) {
    assert.deepEqual(joinTrip(splitTrip(value)), value);
    for (const role of ['editor', 'viewer']) for (const reservations of [false, true]) {
      const visible = sharedView(value, role, { spending: true, reservations });
      assert.deepEqual(visible, sharedView(trip, role, { spending: true, reservations }));
      const hidden = sharedView(value, role, { spending: false, reservations });
      assert.doesNotMatch(JSON.stringify(hidden), /settlement|private-record|balanceMinor|fromId|toId|spending/i);
    }
  }
  const missing = splitTrip(saved);
  missing.delete('settlement-private-record');
  assert.throws(() => joinTrip(missing));
});
