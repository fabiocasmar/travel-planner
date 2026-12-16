import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, pendingVisits } from '../src/domain/visits.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { searchRecovery, recoverySnapshot } from '../src/domain/recovery.mjs';
import { bookshop, now } from './recovery-fixture.mjs';

test('all remaining gaps are checked, including both boundaries and the farther verified opening', () => {
  const { trip, second, third, book, museum } = bookshop();
  const original = structuredClone(trip);
  const { verified, rejected, unresolved } = searchRecovery(trip, book, { now });
  assert.equal(verified.length, 1);
  assert.equal(rejected.length, 3);
  assert.equal(unresolved, true);
  const [best] = verified;
  assert.equal(best.dayId, second.dayId);
  assert.equal(best.extraWalkingMinutes, 5);
  assert.equal(best.extraTravelMinutes, 5);
  assert.equal(best.extraElapsedMinutes, 25);
  assert.equal(best.slackMinutes, 5);
  assert.equal(best.timeline[1].arrival, '10:22');
  assert.equal(best.nextId, museum);
  assert.equal(best.forecast.deltaMinor, 2300);
  const late = rejected.find(item => item.dayId === third.dayId && item.index === 0);
  assert.equal(late.extraTravelMinutes, 14);
  assert.equal(late.slackMinutes, -14);
  assert.equal(late.status, 'blocked');
  const adjusted = searchRecovery(trip, book, { now, breakMinutes: 10 });
  assert.equal(adjusted.verified.length, 0);
  assert.equal(adjusted.rejected.find(item => item.dayId === second.dayId && !item.index).slackMinutes, -5);
  assert.equal(adjusted.adjustments.length, 0);
  assert.deepEqual(trip, original);
  assert.deepEqual(searchRecovery(trip, book, { now }).verified, verified);
});

test('a later deadline becomes the best verified choice when the shorter day is unavailable', () => {
  const { trip, book, hall, second, third } = bookshop();
  const later = editVisit(trip, hall, { time: '11:50' }, { confirmed: true });
  const checked = searchRecovery(later, book, { now });
  assert.deepEqual(checked.verified.map(item => item.dayId), [second.dayId, third.dayId]);
  assert.equal(checked.verified[1].slackMinutes, 6);
  const delayed = searchRecovery(later, book, { now: Date.parse('2034-06-02T09:51:00Z') });
  assert.equal(delayed.verified[0].dayId, third.dayId);
  later.routeData.legs.reverse();
  later.routeData.days.reverse();
  later.routeData.stops.reverse();
  assert.deepEqual(searchRecovery(later, book, { now }).verified, checked.verified);
});

test('a saved minimum permits exactly five minutes, subject to separate consent and recheck', () => {
  const { trip, book, cafe, second } = bookshop({ flexible: true });
  const { verified, adjustments } = searchRecovery(trip, book, { now, breakMinutes: 10 });
  assert.deepEqual(verified, []);
  assert.equal(adjustments.length, 1);
  const [option] = adjustments;
  assert.equal(option.dayId, second.dayId);
  assert.equal(option.adjustment.visitId, cafe);
  assert.equal(option.adjustment.toMinutes, 25);
  assert.equal(option.adjustment.departure, '09:40');
  assert.equal(option.slackMinutes, 0);
  assert.equal(option.tight, true);
  assert.throws(() => recoverySnapshot(trip, option, { now }), /confirm/i);
  const preview = recoverySnapshot(trip, option, { now, confirmAdjustment: true });
  assert.equal(preview.days[1].visits[0].durationMinutes, 25);
  assert.equal(preview.days[1].visits[1].visitId, book);
  assert.equal(preview.routeData.stops.find(stop => stop.visitId === book).breakMinutes, 10);
  assert.equal(trip.days[1].visits[0].durationMinutes, 30);
  assert.equal(pendingVisits(trip).length, 1);
  const shorter = configureRoute(trip, { stops: [{ visitId: cafe, minimumMinutes: 26 }] });
  const locked = editVisit(trip, cafe, { fixed: true, time: '09:15' });
  const done = confirmVisit(trip, cafe, { actualDate: second.date });
  for (const changed of [shorter, locked, done]) {
    assert.deepEqual(searchRecovery(changed, book, { now, breakMinutes: 10 }).adjustments, []);
  }
});

test('recovery preserves facts and payments, and rejects stale, foreign, forged or invalid choices', () => {
  const { trip, first, book } = bookshop();
  const paid = addExpense(trip, first.dayId, { description: 'Guide', amountMinor: 400 });
  const { verified: [best] } = searchRecovery(paid, book, { now });
  const same = searchRecovery(paid, book, { now: now + 60000 }).verified[0];
  assert.equal(best.candidateId, same.candidateId);
  const reordered = Object.fromEntries(Object.entries(best).reverse());
  const next = recoverySnapshot(paid, reordered, { now: now + 60000 });
  assert.deepEqual(next.expenses, paid.expenses);
  assert.equal(next.routeRevision, paid.routeRevision);
  assert.equal(next.factsRevision, paid.factsRevision);
  assert.equal(next.currentVersionId, paid.currentVersionId);
  assert.equal(pendingVisits(next).length, 0);
  assert.equal(next.days[1].visits[0].time, '09:53');
  assert.throws(() => recoverySnapshot(paid, best, { now: Date.parse('2034-06-02T09:46:00Z') }));
  assert.throws(() => recoverySnapshot(paid, { ...best, candidateId: 'forged' }, { now }));
  assert.throws(() => recoverySnapshot(bookshop().trip, best, { now }));
  assert.throws(() => searchRecovery(paid, 'foreign', { now }));
  assert.throws(() => searchRecovery(paid, book, { now: NaN }));
  assert.throws(() => recoverySnapshot(confirmVisit(paid, book, { actualDate: first.date }), best, { now }));
  assert.throws(() => recoverySnapshot(editVisit(paid, book, { estimateMinor: 9900 }), best, { now }));
});

test('an empty day is searchable, past days use their own zones and missing fares remain unknown', () => {
  const { trip, first, second, book } = bookshop();
  const early = Date.parse('2034-06-01T09:00:00Z');
  const report = searchRecovery(trip, book, { now: early });
  assert.equal(report.verified[0].dayId, first.dayId);
  assert.equal(report.verified[0].extraTravelMinutes, 0);
  const shifted = configureRoute(trip, { days: [{ dayId: first.dayId, timeZone: 'Pacific/Honolulu' }] });
  const options = searchRecovery(shifted, book, { now });
  assert.ok([...options.rejected, ...options.verified].some(c => c.dayId === first.dayId));
  const partial = configureRoute(trip, { legs: [{ dayId: second.dayId, fromId: null, toId: book, mode: 'walking', estimateMinor: null }] });
  const candidate = searchRecovery(partial, book, { now }).verified[0];
  assert.equal(candidate.forecast.incomplete, true);
  assert.equal(candidate.forecast.deltaMinor, null);
  assert.equal(searchRecovery(trip, book, { now: Date.parse('2035-01-01T09:00:00Z') }).verified.length, 0);
});

test('tied detours follow the requested preference and saved rests cannot be waived', () => {
  const { trip, book, hall, third } = bookshop();
  let next = editVisit(trip, hall, { time: '11:50', mode: 'transit' }, { confirmed: true });
  next = configureRoute(next, { legs: [
    { dayId: third.dayId, fromId: null, toId: hall, mode: 'transit', minutes: 19, walkingMinutes: 15 },
    { dayId: third.dayId, fromId: book, toId: hall, mode: 'transit', minutes: 12, walkingMinutes: 0 },
  ] });
  assert.deepEqual(searchRecovery(next, book, { now }).verified.map(item => item.dayNumber), [2, 3]);
  const preferred = searchRecovery(next, book, { now, preference: 'walking' });
  assert.deepEqual(preferred.verified.map(item => item.dayNumber), [3, 2]);
  assert.equal(preferred.verified[0].extraWalkingMinutes, -3);
  const protectedTrip = configureRoute(next, { stops: [{ visitId: book, breakMinutes: 10 }] });
  assert.equal(searchRecovery(protectedTrip, book, { now, breakMinutes: 0 }).verified.length, 0);
});

test('a shorter visit can release time absorbed by an opening wait, without double-counting it', () => {
  const { trip, book, cafe } = bookshop({ flexible: true });
  const next = configureRoute(trip, { stops: [
    { visitId: cafe, minimumMinutes: 20 }, { visitId: book, opens: '09:48' },
  ] });
  const [option] = searchRecovery(next, book, { now, breakMinutes: 10 }).adjustments;
  assert.equal(option.extraElapsedMinutes, 30);
  assert.equal(option.adjustment.toMinutes, 25);
});

test('small savings display as negative minor units even below a whole currency unit', async () => {
  const { decimal, money } = await import('../src/ui/controls.mjs');
  assert.equal(decimal(-1, 'EUR'), '-0.01');
  assert.equal(decimal(-6, 'JPY'), '-6');
  assert.equal(decimal(-9, 'KWD'), '-0.009');
  assert.doesNotMatch(money(-1, 'EUR'), /NaN/);
});
