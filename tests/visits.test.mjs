import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip } from '../src/domain/trips.mjs';
import {
  confirmVisit, editVisit, moveVisit, pendingVisits, postponeVisit, previewCompletion,
  undoRoute, upcomingVisits, visitWarnings,
} from '../src/domain/visits.mjs';

function planned() {
  let trip = createTrip({ title: 'Coast', startDate: '2033-02-03', endDate: '2033-02-05', currency: 'EUR' });
  const [thu, fri] = trip.days;
  trip = addVisit(trip, thu.dayId, {
    name: 'Bookshop', time: '11:00', durationMinutes: 20, estimateMinor: 350, note: 'Bring list',
  });
  const first = trip.days[0].visits[0];
  trip = addVisit(trip, fri.dayId, { name: 'Bookshop again', placeId: first.placeId });
  return { trip, first, second: trip.days[1].visits[0], thu, fri };
}

test('moving and reordering preserve links, notes and estimates, and undo restores the original slot', () => {
  const { trip, first, second, fri } = planned();
  const moved = moveVisit(trip, first.visitId, fri.dayId);
  assert.deepEqual(moved.days[0].visits, []);
  assert.deepEqual(moved.days[1].visits, [second, first]);
  assert.equal(moved.routeRevision, trip.routeRevision + 1);
  assert.equal(moved.factsRevision, trip.factsRevision);
  const reordered = moveVisit(moved, first.visitId, fri.dayId, { index: 0 });
  assert.deepEqual(reordered.days[1].visits, [first, second]);
  assert.deepEqual(undoRoute(reordered).days, moved.days);
  assert.deepEqual(undoRoute(moved).days, trip.days);
  assert.throws(() => undoRoute(reordered, moved.routeUndo));
  const changed = editVisit(trip, first.visitId, { name: 'Books', estimateMinor: 0 });
  assert.equal(changed.days[0].visits[0].visitId, first.visitId);
  assert.equal(changed.days[0].visits[0].note, 'Bring list');
  assert.deepEqual(undoRoute(changed).days, trip.days);
});

test('fixed visits need confirmation and overlap checks distinguish adjacent and conflicting slots', () => {
  const { trip, first, second, thu, fri } = planned();
  const locked = editVisit(trip, first.visitId, { fixed: true });
  assert.throws(() => moveVisit(locked, first.visitId, fri.dayId), /fixed/i);
  assert.throws(() => postponeVisit(locked, first.visitId), /fixed/i);
  assert.throws(() => editVisit(locked, first.visitId, { time: '12:00' }), /fixed/i);
  assert.equal(moveVisit(locked, first.visitId, fri.dayId, { confirmed: true }).days[0].visits.length, 0);
  assert.match(visitWarnings(locked, thu.dayId, { time: '10:45', durationMinutes: 16 }), /overlap/i);
  assert.equal(visitWarnings(locked, thu.dayId, { time: '10:45', durationMinutes: 15 }), '');
  assert.equal(visitWarnings(locked, thu.dayId, { time: '11:20', durationMinutes: 25 }), '');
  const timed = editVisit(locked, second.visitId, { time: '11:10' });
  assert.throws(() => moveVisit(timed, second.visitId, thu.dayId), /overlap/i);
  assert.equal(moveVisit(timed, second.visitId, thu.dayId, { confirmed: true }).days[0].visits.length, 2);
});

test('an early completion frees one future slot and survives undo, payment, backup and reload', () => {
  const { trip, first, second, fri } = planned();
  const moved = moveVisit(trip, first.visitId, fri.dayId);
  const preview = previewCompletion(moved, first.visitId);
  assert.equal(preview.plannedDate, fri.date);
  assert.equal(preview.time, '11:00');
  assert.equal(moved.factsRevision, 0);
  const actual = { actualDate: '2033-02-02', note: 'Found a gift' };
  const done = confirmVisit(moved, first.visitId, actual);
  assert.equal(done.factsRevision, 1);
  assert.equal(done.routeRevision, moved.routeRevision);
  assert.equal(done.currentVersionId, moved.currentVersionId);
  assert.deepEqual(confirmVisit(done, first.visitId, actual), done);
  assert.deepEqual(upcomingVisits(done, done.days[1]), [second]);
  assert.throws(() => postponeVisit(done, first.visitId));
  const paid = addExpense(done, fri.dayId, { description: 'Gift', amountMinor: 500 });
  const reloaded = fromBackup(JSON.parse(JSON.stringify(toBackup(paid))));
  const restored = undoRoute(reloaded);
  assert.equal(restored.visitFacts[0].actualDate, actual.actualDate);
  assert.equal(restored.visitFacts[0].plannedDate, fri.date);
  assert.equal(restored.visitFacts[0].note, actual.note);
  assert.deepEqual(restored.expenses, paid.expenses);
  assert.equal(restored.factsRevision, done.factsRevision);
  assert.equal(restored.routeRevision, done.routeRevision + 1);
  assert.deepEqual(upcomingVisits(restored, restored.days[0]), []);
  assert.deepEqual(upcomingVisits(restored, restored.days[1]), [second]);
  assert.deepEqual(pendingVisits(restored), []);
});

test('a postponed visit remains local, appears once and can be scheduled or completed', () => {
  const { trip, first, fri } = planned();
  const later = postponeVisit(trip, first.visitId);
  assert.equal(later.routeRevision, trip.routeRevision + 1);
  assert.equal(later.factsRevision, trip.factsRevision);
  assert.deepEqual(pendingVisits(later), [first]);
  assert.throws(() => postponeVisit(later, first.visitId));
  assert.deepEqual(pendingVisits(planned().trip), []);
  const scheduled = moveVisit(later, first.visitId, fri.dayId);
  assert.deepEqual(pendingVisits(scheduled), []);
  assert.deepEqual(pendingVisits(undoRoute(scheduled)), [first]);
  const done = confirmVisit(later, first.visitId, { actualDate: '2033-02-05' });
  assert.deepEqual(pendingVisits(done), []);
  assert.deepEqual(upcomingVisits(undoRoute(done), trip.days[0]), []);
});

test('legacy visits remain valid and invalid route data cannot be restored', () => {
  const { trip, first } = planned();
  const legacy = structuredClone(trip);
  delete legacy.routeUndo;
  for (const day of legacy.days) {
    for (const visit of day.visits) {
      for (const field of ['time', 'fixed', 'durationMinutes', 'estimateMinor', 'note']) delete visit[field];
    }
  }
  assert.deepEqual(fromBackup(toBackup(legacy)), legacy);
  assert.throws(() => updateTrip(trip, { currency: 'JPY' }));
  assert.throws(() => editVisit(trip, first.visitId, { visitId: 'changed' }));
  for (const change of [
    { time: '25:00' }, { fixed: true, time: '' }, { durationMinutes: -10 }, { estimateMinor: 0.5 },
  ]) assert.throws(() => editVisit(trip, first.visitId, change));
  const backup = toBackup(postponeVisit(trip, first.visitId));
  for (const mutate of [
    t => { t.pendingVisits.push(first); },
    t => { t.routeUndo.previous.visitId = 'other'; },
    t => { t.routeUndo.index = -1; },
    t => { t.visitFacts = [{ visitId: 'missing' }]; },
  ]) {
    const invalid = structuredClone(backup);
    mutate(invalid.trip);
    assert.throws(() => fromBackup(invalid));
  }
});
