import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDelay } from '../src/domain/delay.mjs';
import { addExpense, addVisit, createTrip, fromBackup, toBackup } from '../src/domain/trips.mjs';
import { clock, gallery, now } from './delay-fixture.mjs';
import { configureRoute, dayRules } from '../src/domain/routes.mjs';
import { approveProposal, makeProposal, previewProposal, undoProposal } from '../src/domain/proposals.mjs';
import { confirmVisit, pendingVisits, upcomingVisits } from '../src/domain/visits.mjs';
import { saveReservation } from '../src/domain/reservations.mjs';

const access = { canEdit: true, now };

test('a single delay compares the route to the buffered reservation, leaving the source untouched', () => {
  const { trip, dayId, lookout, book, dinner, second } = gallery();
  const before = structuredClone(trip);
  const report = compareDelay(trip, dayId, clock);
  assert.deepEqual([report.startTime, report.dueBy, report.availableMinutes], ['18:10', '19:20', 70]);
  const [direct, keep] = report.options;
  for (const [option, metrics, order] of [
    [report.original, [85, 40, 45, 0, -15, '17:55'], [lookout, book, dinner]],
    [direct, [10, 10, 0, 0, 60, '19:10'], [dinner]],
    [keep, [60, 35, 25, 0, 10, '18:20'], [lookout, dinner]],
  ]) {
    assert.deepEqual([option.durationMinutes, option.walkingMinutes, option.visitMinutes,
      option.restMinutes, option.slackMinutes, option.latestStart], metrics);
    assert.deepEqual(option.route.order, order);
    assert.equal(option.route.timeline.at(-1).fixed, true);
  }
  assert.deepEqual(direct.pending.map(v => v.visitId), [lookout, book]);
  assert.deepEqual(keep.pending.map(v => v.visitId), [book]);
  assert.equal(direct.forecast.deltaMinor, -2700);
  assert.equal(keep.forecast.deltaMinor, -2100);
  for (const option of report.options) {
    assert.deepEqual(option.moves.map(m => [m.visitId, m.dayId, m.index, m.slackMinutes]), [[book, second.dayId, 0, 5]]);
  }
  assert.deepEqual(compareDelay(trip, dayId, { now, baseTime: '18:10' }), report);
  assert.deepEqual(trip, before);
});

test('goal, pace and selected family preference rank only feasible alternatives', () => {
  const { trip, dayId, lookout, book, leg } = gallery();
  const compare = (prefs, source = trip) => compareDelay(source, dayId, { ...clock, ...prefs });
  assert.equal(compare({ tired: true }).recommended, 'walk');
  assert.equal(compare({ tired: true, goal: 'keep' }).recommended, 'keep');
  assert.equal(compare({ familyStopId: lookout }).recommended, 'keep');
  assert.equal(compare({ familyStopId: lookout, goal: 'walk' }).recommended, 'walk');
  const both = configureRoute(trip, { legs: [leg(null, book, 5)] });
  assert.equal(compare({ familyStopId: book }, both).options[1].operation.keepId, book);
  assert.equal(compare({ familyStopId: lookout }, both).options[1].operation.keepId, lookout);
  const slow = configureRoute(trip, { days: [{ dayId, pacePercent: 150 }] });
  const limited = compare({ goal: 'keep' }, slow);
  assert.equal(limited.recommended, 'walk');
  assert.equal(limited.options[0].walkingMinutes, 15);
  assert.equal(limited.options[1].route.status, 'blocked');
  const late = compare({ baseTime: '19:11', delayMinutes: 0 });
  assert.equal(late.recommended, null);
  assert.ok(late.options.every(option => option.route.blockers.some(message => message.includes('Dinner'))));
});

test('a protected break stays in place, inaccessible or unknown transfers cannot be approved', async () => {
  const { trip, dayId, lookout, dinner, leg } = gallery();
  const protectedTrip = configureRoute(trip, { stops: [{ visitId: lookout, breakMinutes: 11 }] });
  const report = compareDelay(protectedTrip, dayId, clock);
  assert.equal(report.recommended, null);
  assert.equal(report.options[0].restMinutes, 11);
  assert.ok(report.options.every(option => option.route.order.includes(lookout)));
  const accessible = configureRoute(trip, {
    days: [{ dayId, accessible: true }], legs: [{ ...leg(null, dinner, 10), accessible: false }],
  });
  const blocked = compareDelay(accessible, dayId, clock);
  assert.equal(blocked.recommended, null);
  assert.match(blocked.options[0].route.blockers.join(' '), /inaccessible/);
  const partial = configureRoute(trip, { legs: [leg(null, dinner, null)] });
  const direct = compareDelay(partial, dayId, clock).options[0];
  assert.equal(direct.route.status, 'unverified');
  assert.equal(direct.durationMinutes, null);
  assert.equal(direct.latestStart, null);
  await assert.rejects(previewProposal(partial, makeProposal(partial, [direct.operation], 'missing'), access));
});

test('approval changes both days once, undo overlays later facts and payments and leaves the reservation intact', async () => {
  const { trip, dayId, lookout, book, dinner, museum, second } = gallery();
  const [direct] = compareDelay(trip, dayId, clock).options;
  const operation = { ...direct.operation, move: { visitId: book, dayId: second.dayId, index: 0 } };
  const proposal = makeProposal(trip, [operation], 'compare');
  const preview = await previewProposal(trip, proposal, access);
  assert.deepEqual(preview.days.map(day => day.after.order), [[dinner], [book, museum]]);
  assert.deepEqual(preview.forecast.days.map(d => d.deltaMinor), [-2700, 2100]);
  assert.equal(preview.forecast.deltaMinor, -600);
  assert.doesNotMatch(JSON.stringify(preview), /Private table/);
  const approved = await approveProposal(trip, preview, access);
  assert.equal(approved.routeRevision, trip.routeRevision + 1);
  assert.equal(dayRules(approved, approved.days[0]).startTime, '18:10');
  assert.deepEqual(pendingVisits(approved).map(v => v.visitId), [lookout]);
  assert.deepEqual(approved.expenses, []);
  assert.deepEqual(approved.reservations, trip.reservations);
  assert.equal(await approveProposal(approved, preview, access), approved);
  const paid = addExpense(approved, dayId, { description: 'Snack', amountMinor: 200 });
  const done = confirmVisit(paid, museum, { actualDate: trip.startDate, note: 'Early' });
  const restored = fromBackup(toBackup(done));
  const undone = undoProposal(restored, access);
  assert.deepEqual(undone.routeData, trip.routeData);
  assert.deepEqual(undone.days, trip.days);
  assert.deepEqual(undone.visitFacts, done.visitFacts);
  assert.deepEqual(undone.expenses, paid.expenses);
  assert.deepEqual(upcomingVisits(undone, undone.days[1]), []);
  await assert.rejects(previewProposal(undone, makeProposal(trip, [operation], 'old'), access), /changed/);
});

test('clock drift, conflicting reservations, foreign stops and forged slots fail closed at review', async () => {
  const { trip, dayId, lookout, dinner, book, second } = gallery();
  const operation = compareDelay(trip, dayId, clock).options[0].operation;
  const proposal = makeProposal(trip, [operation], 'delay');
  const preview = await previewProposal(trip, proposal, access);
  await assert.rejects(approveProposal(trip, preview, { ...access, now: Date.parse('2034-06-01T18:11Z') }), /time|clock/i);
  await assert.rejects(approveProposal(confirmVisit(trip, lookout, { actualDate: trip.startDate }), preview, access), /changed/);
  const changed = saveReservation(trip, { ...trip.reservations[0], time: '19:00' });
  await assert.rejects(approveProposal(changed, preview, access), /reservation/i);
  for (const patch of [{ keepId: dinner }, { keepId: 'foreign' },
    { move: { visitId: dinner, dayId: second.dayId, index: 0 } },
    { move: { visitId: book, dayId: second.dayId, index: 1 } }]) {
    await assert.rejects(previewProposal(trip, makeProposal(trip, [{ ...operation, ...patch }], 'forged'), access));
  }
  assert.throws(() => makeProposal(trip, [{ ...operation, force: true }], 'unknown'));
  assert.throws(() => makeProposal(trip, [operation, operation], 'two'));
  assert.throws(() => compareDelay(trip, dayId, { ...clock, baseTime: '23:30' }), /day/);
  assert.throws(() => compareDelay(trip, dayId, { ...clock, delayMinutes: -10 }));
});

test('undo cannot move a visit that acquired a confirmed reservation after the approval', async () => {
  const { trip, dayId, book, second } = gallery();
  const [direct] = compareDelay(trip, dayId, clock).options;
  const op = { ...direct.operation, move: { visitId: book, dayId: second.dayId, index: 0 } };
  const review = await previewProposal(trip, makeProposal(trip, [op], 'later-booking'), access);
  const applied = await approveProposal(trip, review, access);
  const booked = saveReservation(applied, {
    dayId: second.dayId, visitId: book, date: second.date, time: '09:53', timeZone: 'UTC',
    attendeeIds: [trip.participants[0].id], status: 'confirmed', deadline: '',
    amountMinor: 2000, depositMinor: 0, penaltyMinor: 0, feeMinor: 0,
    providerReference: '', paymentIds: [],
  });
  assert.throws(() => undoProposal(booked, access), /reservation/i);
  assert.equal(booked.reservations.length, 2);
});

test('a wait absorbs a later start but a closing time limits the latest departure', () => {
  const { trip, dayId, lookout } = gallery();
  const timed = configureRoute(trip, {
    stops: [{ visitId: lookout, alwaysOpen: false, opens: '18:30', closes: '18:57' }],
  });
  const keep = compareDelay(timed, dayId, clock).options[1];
  assert.deepEqual([keep.waitMinutes, keep.durationMinutes, keep.slackMinutes, keep.latestStart], [5, 65, 5, '18:17']);
});

test('local clocks use the selected time zone and reject nonexistent wall times', () => {
  const { trip, dayId } = gallery();
  const shifted = configureRoute(trip, { days: [{ dayId, timeZone: 'Europe/Paris' }] });
  const report = compareDelay(shifted, dayId, { now, baseTime: '20:10' });
  assert.deepEqual([report.dueBy, report.availableMinutes, report.options[0].latestStart], ['21:20', 70, '21:10']);
  assert.throws(() => compareDelay(shifted, dayId, { now, baseTime: '18:10' }), /time/);

  let dst = createTrip({ title: 'Spring', startDate: '2032-03-14', endDate: '2032-03-14' });
  const id = dst.days[0].dayId;
  dst = addVisit(dst, id, { name: 'Train', time: '05:00', fixed: true, durationMinutes: 30, mode: 'walking' });
  dst = configureRoute(dst, {
    days: [{ dayId: id, origin: 'Hotel', timeZone: 'America/New_York' }],
    legs: [{ dayId: id, fromId: null, toId: dst.days[0].visits[0].visitId, mode: 'walking', minutes: 10 }],
  });
  const before = Date.parse('2032-03-14T06:00:00Z');
  assert.throws(() => compareDelay(dst, id, { now: before, baseTime: '02:10' }), /missing/);
  assert.equal(compareDelay(dst, id, { now: before, baseTime: '01:30', delayMinutes: 30 }).startTime, '03:00');
});

test('a saved slower pace favors walking less when both routes still fit unless the traveler chooses otherwise', () => {
  const { trip, dayId } = gallery();
  const paced = configureRoute(trip, { days: [{ dayId, pacePercent: 110 }] });
  const automatic = compareDelay(paced, dayId, clock);
  assert.ok(automatic.options.every(o => o.route.status === 'verified'));
  assert.equal(automatic.recommended, 'walk');
  assert.equal(compareDelay(paced, dayId, { ...clock, goal: 'keep' }).recommended, 'keep');
});

test('the shortest detour can move a skipped visit after the commitment, never back ahead of it', async () => {
  const { trip, dayId, book, dinner, leg } = gallery();
  const later = configureRoute(trip, {
    stops: [{ visitId: book, closes: '22:00' }], legs: [leg(dinner, book, 3), leg(null, book, 1)],
  });
  const [direct] = compareDelay(later, dayId, clock).options;
  const chosen = direct.moves.find(m => m.visitId === book);
  assert.deepEqual([chosen.dayId, chosen.index], [dayId, 1]);
  const op = { ...direct.operation, move: { visitId: book, dayId, index: 1 } };
  const preview = await previewProposal(later, makeProposal(later, [op], 'same-day'), access);
  assert.deepEqual(preview.days[0].after.order, [dinner, book]);
  const repeat = { ...op, move: { ...op.move, index: 0 } };
  await assert.rejects(previewProposal(later, makeProposal(later, [repeat], 'earlier'), access));
});

test('a next-day slot in another zone must still be in the future at the delayed departure', () => {
  const { trip, dayId, book, second } = gallery();
  const zone = 'Pacific/Kiritimati';
  trip.days[0].visits.find(v => v.visitId === book).timeZone = '';
  Object.assign(trip.days[1].visits[0], { time: '08:40', timeZone: zone });
  const shifted = configureRoute(trip, {
    days: [{ dayId: second.dayId, timeZone: zone, startTime: '07:20' }],
    stops: [{ visitId: book, opens: '07:00' }],
  });
  const before = compareDelay(shifted, dayId, { now, baseTime: '17:20' });
  assert.equal(before.options[0].moves[0].dayId, second.dayId);
  const delayed = compareDelay(shifted, dayId, clock);
  assert.equal(delayed.options[0].moves.length, 0);
});
