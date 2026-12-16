import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareForecast, forecast, forecastExport, setCommitment, setDayClosed, setForecastSettings,
} from '../src/domain/forecast.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import { confirmVisit, moveVisit, undoRoute } from '../src/domain/visits.mjs';

function itinerary(estimateMinor = 10000) {
  const trip = createTrip({
    title: 'Seaside', startDate: '2040-01-01', endDate: '2040-01-02', budgetMinor: 15000,
    currency: 'EUR', participants: ['A', 'B'],
  });
  return addVisit(trip, trip.days[0].dayId, { name: 'Lunch', estimateMinor });
}

test('a released estimate leaves only actual payments and the unpaid obligation', () => {
  const trip = itinerary();
  const dayId = trip.days[0].dayId;
  const itemId = trip.days[0].visits[0].visitId;
  const paid = addExpense(trip, dayId, { description: 'Prepayment', amountMinor: 4000, plannedItemId: itemId });
  assert.equal(forecast(paid).forecastMinor, 10000);
  const plan = setCommitment(paid, { kind: 'visit', dayId, itemId, label: 'Lunch', remainingMinor: 2000, released: true });
  const f = forecast(plan);
  assert.equal(f.paidMinor, 4000);
  assert.equal(f.committedMinor, 2000);
  assert.equal(f.estimatedMinor, 0);
  assert.equal(f.forecastMinor, 6000);
  assert.equal(f.remainingMinor, 11000);
  assert.equal(f.projectedRemainingMinor, 9000);
  const settled = addExpense(plan, dayId, { description: 'Balance', amountMinor: 2000, plannedItemId: itemId });
  assert.equal(forecast(settled).committedMinor, 0);
  assert.equal(forecast(settled).forecastMinor, 6000);
  assert.deepEqual(fromBackup(toBackup(settled)), settled);
});

test('cutoffs constrain cash needs and a buffer is reserved once without changing costs', () => {
  const trip = itinerary(1000);
  const withStay = setCommitment(trip, {
    kind: 'manual', itemId: 'stay', label: 'Stay', dayId: trip.days[1].dayId, estimateMinor: 5000,
    remainingMinor: 2000, released: false,
  });
  const plan = setForecastSettings(withStay, { cutoffDate: '2040-01-01', cashAvailableMinor: 400, bufferMinor: 200 });
  assert.equal(forecast(plan).forecastMinor, 6000);
  assert.equal(forecast(plan).cashNeededMinor, 800);
  assert.equal(forecast(plan, { cutoffDate: '2040-01-02' }).cashNeededMinor, 5800);
  assert.equal(forecast(plan).projectedRemainingMinor, 8800);
  assert.equal(plan.expenses.length, 0);
});

test('zero-spend closure and a late charge reconcile by itinerary day, including exact allocations in the export', () => {
  const trip = itinerary(0);
  const closed = trip.days.reduce((next, day) => setDayClosed(next, day.dayId, true), trip);
  assert.equal(forecast(closed).finalMinor, 0);
  const paid = addExpense(closed, trip.days[1].dayId, {
    description: 'Flight snack', date: '2040-01-03', amountMinor: 777,
    allocations: trip.participants.map(({ id }, index) => ({ budgetOwnerId: id, amountMinor: 389 - index })),
  });
  const result = forecastExport(paid);
  assert.equal(result.finalMinor, 777);
  assert.deepEqual(result.days.map(d => d.paidMinor), [0, 777]);
  assert.deepEqual(result.allocations.map(a => a.amountMinor), [389, 388]);
  assert.equal(result.days.reduce((sum, d) => sum + d.paidMinor, 0), result.finalMinor);
  assert.equal(result.allocations.reduce((sum, a) => sum + a.amountMinor, 0), result.finalMinor);
  assert.equal(forecast(setDayClosed(paid, trip.days[0].dayId, false)).finalMinor, null);
  assert.doesNotMatch(JSON.stringify(result), /Flight snack|Seaside/);
});

test('relative-day comparisons show a subtotal, name missing categories and leave transactions untouched', () => {
  const trip = itinerary(2000);
  trip.startDate = trip.endDate = '';
  for (const day of trip.days) day.date = '';
  const plan = setCommitment(trip, {
    kind: 'manual', itemId: 'lodging', label: 'Lodging', dayId: trip.days[0].dayId, estimateMinor: null,
    remainingMinor: 0, released: false,
  });
  const f = forecast(plan);
  assert.equal(f.knownMinor, 2000);
  assert.equal(f.budgetMinor, 15000);
  assert.equal(f.forecastMinor, null);
  assert.match(f.missing.join(' '), /Lodging/);
  assert.equal(f.projectedRemainingMinor, null);
  assert.equal(f.paidMinor, 0);
  assert.deepEqual(plan.expenses, []);
  assert.throws(() => setDayClosed(plan, trip.days[0].dayId, true));
});

test('a moved meal and two new fares replace one fare without modifying the preview source', () => {
  const trip = itinerary(2000);
  const [a, b] = trip.days;
  const beforeLegs = [{ dayId: b.dayId, legId: 'before', estimateMinor: 300 }];
  const afterLegs = ['in', 'out'].map(legId => ({ dayId: b.dayId, legId, estimateMinor: 300 }));
  const saved = structuredClone(trip);
  const next = moveVisit(trip, a.visits[0].visitId, b.dayId);
  const diff = compareForecast(trip, next, { beforeLegs, afterLegs });
  assert.equal(diff.deltaMinor, 300);
  assert.deepEqual(diff.days.map(day => day.deltaMinor), [-2000, 2300]);
  assert.equal(diff.after.forecastMinor, 2600);
  assert.deepEqual(trip, saved);
  afterLegs[0].estimateMinor = null;
  const unknown = compareForecast(trip, next, { beforeLegs, afterLegs });
  assert.equal(unknown.incomplete, true);
  assert.equal(unknown.deltaMinor, null);
  assert.equal(unknown.days[1].deltaMinor, null);
  assert.equal(unknown.days[0].deltaMinor, -2000);
  assert.equal(unknown.after.knownMinor, 2300);
  assert.match(unknown.after.missing.join(' '), /fare/i);
});

test('a paid ride and binding commitments survive route removal, payment corrections and undo', () => {
  const trip = itinerary(2000);
  const [a, b] = trip.days;
  const payment = addExpense(trip, a.dayId, { description: 'Ride', amountMinor: 200 });
  const paid = setCommitment(payment, {
    kind: 'leg', itemId: 'ride:old', dayId: a.dayId, label: 'Ride', remainingMinor: 100, released: false,
    paymentIds: [payment.expenses[0].expenseId],
  });
  const old = [{ dayId: a.dayId, legId: 'ride:old', estimateMinor: 500 }];
  const next = moveVisit(paid, a.visits[0].visitId, b.dayId);
  const diff = compareForecast(paid, next, { beforeLegs: old, afterLegs: [] });
  assert.equal(diff.before.forecastMinor, 2500);
  assert.equal(diff.after.forecastMinor, 2300);
  assert.equal(diff.after.days[0].committedMinor, 100);
  assert.equal(diff.deltaMinor, -200);
  const latest = addExpense(next, b.dayId, { description: 'Snack', amountMinor: 111 });
  const undone = forecast(undoRoute(latest), { legs: old });
  assert.equal(undone.forecastMinor, 2611);
  assert.deepEqual(undone.days.map(day => day.paidMinor), [200, 111]);
  const completed = confirmVisit(next, a.visits[0].visitId, { actualDate: a.date });
  assert.equal(forecast(completed).estimatedMinor, 0);
});

test('bad settings, repeated payment links and ambiguous day references fail without changing the plan', () => {
  const trip = itinerary();
  const paid = addExpense(trip, trip.days[0].dayId, { description: 'Paid', amountMinor: 100 });
  const input = { kind: 'manual', itemId: 'one', dayId: trip.days[0].dayId, label: 'Hotel',
    remainingMinor: 20, released: false, paymentIds: [paid.expenses[0].expenseId] };
  const plan = setCommitment(paid, input);
  assert.throws(() => setCommitment(plan, { ...input, itemId: 'two' }));
  assert.throws(() => setForecastSettings(plan, { bufferMinor: -1 }));
  assert.throws(() => setForecastSettings(plan, { cutoffDate: '2040-02-30' }));
  assert.throws(() => setForecastSettings(plan, { closedDayIds: ['missing'] }));
  assert.throws(() => updateTrip(setForecastSettings(trip, { bufferMinor: 25 }), { currency: 'JPY' }));
  const backup = toBackup(plan);
  backup.trip.forecastSettings.items[0].unknown = true;
  assert.throws(() => fromBackup(backup));
  assert.deepEqual(plan.expenses, paid.expenses);
});

test('a standalone commitment with a known amount needs no separate estimate', () => {
  const trip = itinerary(0);
  const next = setCommitment(trip, {
    itemId: 'room', kind: 'manual', dayId: trip.days[0].dayId, label: 'Room',
    remainingMinor: 3500, released: false,
  });
  assert.equal(forecast(next).forecastMinor, 3500);
});

test('clearing the last forecast setting releases the currency guard', () => {
  const trip = createTrip({ title: 'Week away', currency: 'EUR' });
  const active = setForecastSettings(trip, { bufferMinor: 20 });
  assert.throws(() => updateTrip(active, { currency: 'JPY' }));
  const reset = setForecastSettings(active, { bufferMinor: 0 });
  assert.equal(updateTrip(reset, { currency: 'JPY' }).currency, 'JPY');
});

test('an activity linked to either half of a deposit pair receives both credits exactly once', () => {
  const trip = itinerary();
  const [a, b] = trip.days;
  const itemId = a.visits[0].visitId;
  for (const [first, last] of [[false, true], [true, false], [true, true]]) {
    const advance = addExpense(trip, a.dayId, {
      description: 'Advance', expenseId: 'advance', amountMinor: 4000, isDeposit: true,
      plannedItemId: first ? itemId : undefined,
    });
    const settled = addExpense(advance, b.dayId, {
      description: 'Balance', expenseId: 'balance', amountMinor: 6000, depositId: 'advance',
      plannedItemId: last ? itemId : undefined,
    });
    assert.equal(forecast(settled).forecastMinor, 10000);
    const committed = setCommitment(settled, {
      itemId, dayId: a.dayId, kind: 'visit', label: 'Lunch', remainingMinor: 500, released: true,
    });
    assert.equal(committed.forecastSettings.items[0].minimumMinor, 10500);
    assert.equal(forecast(committed).forecastMinor, 10500);
    const backup = toBackup(settled);
    backup.trip.expenses.reverse();
    const restored = fromBackup(backup);
    assert.equal(forecast(restored).forecastMinor, 10000);
    assert.deepEqual(forecastExport(restored).days.map(day => day.paidMinor), [4000, 6000]);
    assert.deepEqual(restored.expenses[1], advance.expenses[0]);
  }
});

test('a manually linked deposit or settlement credits the entire pair and conflicting links fail closed', () => {
  const trip = itinerary(10000);
  const [day] = trip.days;
  const itemId = day.visits[0].visitId;
  const prepayment = addExpense(trip, day.dayId, {
    expenseId: 'advance', amountMinor: 4000, isDeposit: true, description: 'Advance',
  });
  const balance = { expenseId: 'last', amountMinor: 6000, description: 'Balance', depositId: 'advance' };
  const settled = addExpense(prepayment, day.dayId, balance);
  const other = { kind: 'manual', itemId: 'other', dayId: day.dayId, label: 'Stay', remainingMinor: 0, released: true };
  for (const [id, opposite] of [['advance', 'last'], ['last', 'advance']]) {
    const linked = setCommitment(settled, {
      kind: 'visit', itemId, dayId: day.dayId, label: 'Lunch', remainingMinor: 0, released: false, paymentIds: [id],
    });
    assert.equal(forecast(linked).forecastMinor, 10000);
    assert.throws(() => setCommitment(linked, { ...other, paymentIds: [opposite] }), /deposit/i);
  }
  const bound = setCommitment(prepayment, { ...other, paymentIds: ['advance'] });
  assert.throws(() => addExpense(bound, day.dayId, { ...balance, plannedItemId: itemId }), /deposit/i);
  const backup = toBackup(addExpense(bound, day.dayId, balance));
  backup.trip.expenses[1].plannedItemId = itemId;
  assert.throws(() => fromBackup(backup), /deposit/i);
});
