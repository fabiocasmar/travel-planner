import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrip, addVisit, addExpense, toBackup, fromBackup } from '../src/domain/trips.mjs';
import { nextAdventure, setPlanning } from '../src/domain/ideas.mjs';
import { confirmVisit, postponeVisit } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { saveReservation, recordRefund } from '../src/domain/reservations.mjs';
import { copyTemplate } from '../src/domain/copy-template.mjs';
import { readTemplate } from '../src/integrations/templates.mjs';
import { saveReflection, tripSummary, placeTemplate } from '../src/domain/wrap-up.mjs';

function finished() {
  let trip = createTrip({ title: 'Private title', currency: 'EUR', startDate: '2031-08-03',
    endDate: '2031-08-04', participants: ['Companion', 'Second'] });
  const [{ dayId, date }, other] = trip.days;
  trip = addVisit(trip, dayId, { name: 'Exhibition', city: 'Bay', location: 'Private location', estimateMinor: 1400 });
  trip = addVisit(trip, dayId, { name: 'Lunch', estimateMinor: 700, note: 'Private detail' });
  trip = addVisit(trip, other.dayId, { name: 'Walk', city: 'Bay' });
  trip = addVisit(trip, other.dayId, { name: 'Pier' });
  const [{ visitId }, meal] = trip.days[0].visits;
  trip = configureRoute(trip, { stops: [{ visitId: meal.visitId, meal: true }] });
  trip = postponeVisit(trip, trip.days[1].visits[1].visitId);
  trip = confirmVisit(trip, visitId, { actualDate: date, note: 'Favorite exhibit' });
  trip = addExpense(trip, dayId, { description: 'Entry', amountMinor: 1200, plannedItemId: visitId });
  trip = saveReservation(trip, {
    visitId, dayId, date, time: '14:00', timeZone: 'UTC', attendeeIds: [trip.participants[0].id],
    status: 'confirmed', deadline: '', amountMinor: 1200, depositMinor: 0, penaltyMinor: 0,
    feeMinor: 0, providerReference: 'Private reference', paymentIds: [],
  });
  trip = recordRefund(trip, trip.reservations[0].reservationId,
    { expenseId: trip.expenses[0].expenseId, amountMinor: 200, date });
  return setPlanning(trip, { stage: 'Completed', notes: 'Private notes' });
}

test('a private recap survives a fresh restore and reflects a late charge, net of refunds', () => {
  const trip = saveReflection(finished(), 'Private journal');
  const again = fromBackup(JSON.parse(JSON.stringify(toBackup(trip))));
  assert.equal(again.reservations[0].status, 'confirmed');
  assert.equal(again.reservations[0].providerReference, '');
  assert.equal(again.planning.notes, 'Private notes');
  assert.equal(again.visitFacts[0].note, 'Favorite exhibit');
  assert.equal(again.wrapUp.reflection, 'Private journal');
  const summary = tripSummary(again);
  assert.deepEqual(summary.completed.map(v => v.name), ['Exhibition']);
  assert.deepEqual(summary.skipped.map(v => v.name), ['Lunch', 'Walk', 'Pier']);
  assert.equal(summary.spentMinor, 1000);
  assert.equal(summary.categories.Activities.actual, 1000);
  assert.equal(summary.categories.Activities.planned, null);
  assert.equal(summary.categories.Meals.planned, 700);
  const late = addExpense(again, again.days[1].dayId, { description: 'Late', amountMinor: 30, category: 'Meals' });
  assert.equal(tripSummary(late).spentMinor, 1030);
  assert.equal(tripSummary(late).categories.Meals.actual, 30);
  const bad = toBackup(late);
  bad.trip.wrapUp.extra = 'skip';
  assert.throws(() => fromBackup(bad));
  assert.throws(() => addExpense(late, late.days[1].dayId, { description: 'X', amountMinor: 1, category: 'Invalid' }));
});

test('only selected places enter a new adventure, detached from the completed trip', () => {
  const past = finished();
  const [first,, last] = tripSummary(past).skipped;
  const draft = nextAdventure(past, 'Another trip', [first.visitId, last.visitId]);
  assert.deepEqual(draft.days[0].visits.map(v => v.name), ['Lunch', 'Pier']);
  assert.equal(draft.days[0].visits[0].estimateMinor, null);
  assert.notEqual(draft.days[0].visits[0].visitId, first.visitId);
  assert.equal(draft.participants.length, 1);
  assert.deepEqual(draft.expenses, []);
  assert.doesNotMatch(JSON.stringify(draft), /Private|Companion|refunds|visitFacts|Exhibition/);
  assert.throws(() => nextAdventure(past, 'Other', ['unknown']));
  assert.throws(() => nextAdventure(past, 'Other', [last.visitId, last.visitId]));
});

test('place templates round-trip in schedule order without private data or invented prices', async () => {
  const past = finished();
  const raw = JSON.stringify(placeTemplate(past));
  assert.doesNotMatch(raw, /Private|Companion|Entry|Pier|2031|expense|payment|note|visitId|estimate|reservations|wrapUp|deadline/);
  const template = await readTemplate(new Blob([raw]));
  const trip = copyTemplate(template, { startDate: '2038-01-01', participants: ['Traveler'] });
  assert.deepEqual(trip.days.map(d => d.visits.map(v => v.name)), [['Exhibition', 'Lunch'], ['Walk']]);
  assert.equal(trip.days[0].visits[0].city, 'Bay');
  assert.equal(trip.days[0].visits[0].estimateMinor, null);
  assert.equal(trip.routeData.stops[0].meal, true);
  template.days[0].stops[0].note = 'Private';
  assert.throws(() => copyTemplate(template, { startDate: '2038-01-01' }));
  past.days[0].visits[0].name = 'https://invalid.example';
  assert.throws(() => placeTemplate(past), /Remove/);
});
