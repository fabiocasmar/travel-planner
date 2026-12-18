import assert from 'node:assert/strict';
import test from 'node:test';
import { compareDelay, compareDisruption } from '../src/domain/delay.mjs';
import { approveProposal, makeProposal, previewProposal, undoProposal } from '../src/domain/proposals.mjs';
import { configureRoute, dayRules, routeClock } from '../src/domain/routes.mjs';
import { addExpense, addVisit, createTrip, toBackup } from '../src/domain/trips.mjs';
import { confirmVisit, editVisit, pendingVisits, postponeVisit, upcomingVisits } from '../src/domain/visits.mjs';
import { replacementForDay, searchRecovery } from '../src/domain/recovery.mjs';
import { weatherStops } from '../src/domain/weather.mjs';
import { clock, gallery, now, longerWalks, transitWalks } from './delay-fixture.mjs';
import { dayInZone, zones } from './disruption-zones.mjs';

const options = (report, query, time = now) => ({ canEdit: true, now: time, disruption: { proof: report.proof, query } });
const action = (trip, choice) => makeProposal(trip, [choice.operation], crypto.randomUUID());

function rainCase() {
  const fixture = gallery();
  const { book, dayId } = fixture;
  const trip = configureRoute(fixture.trip, { stops: [{ visitId: book, latitude: 1, longitude: 2 }] });
  const stop = weatherStops(trip, trip.days[0])[0];
  const weather = { stop, source: 'manual', entry: {
    checkedAt: now, period: 'afternoon', rain: 80, feelsLike: 11, wind: 20,
    children: false, breaks: false, accessible: false, usePreferences: false, packed: [],
  } };
  return { ...fixture, trip, dayId, query: { ...clock, delayMinutes: 10, reason: 'rain', visitId: book, weather } };
}

test('reviewed rain replanning preserves a booking, a completed stop, payments, replay and undo', async () => {
  const { trip, query, dayId, done, dinner, book, lookout } = rainCase();
  const before = structuredClone(trip);
  const report = compareDisruption(trip, dayId, query);
  assert.equal(report.startTime, '17:30');
  assert.equal(report.protected.find(row => row.visitId === dinner).kind, 'booked');
  assert.ok(report.options.length > 1);
  assert.equal(report.weather.rain, 80);
  const [choice] = report.options;
  assert.deepEqual(choice.skipped.map(v => v.visitId), [book]);
  assert.equal(choice.route.status, 'verified');
  assert.ok(Number.isFinite(choice.route.elapsedMinutes));
  assert.ok(Number.isFinite(choice.forecast.knownDeltaMinor));
  assert.deepEqual(trip, before);
  const proposal = action(trip, choice);
  assert.doesNotMatch(JSON.stringify(proposal), /rain|weather|checkedAt|Private table|Gallery/);
  const access = options(report, query);
  await assert.rejects(previewProposal(trip, proposal, { canEdit: true, now }), /replan/i);
  const preview = await previewProposal(trip, proposal, access);
  assert.deepEqual(preview.blockers, []);
  await assert.rejects(approveProposal(trip, preview, { ...access, canEdit: false }), /authorized/);
  const approved = await approveProposal(trip, preview, access);
  assert.deepEqual(approved.days[0].visits.map(v => v.visitId), [done, lookout, dinner]);
  assert.equal(dayRules(approved, approved.days[0]).startTime, '17:30');
  assert.equal(pendingVisits(approved)[0].visitId, book);
  assert.deepEqual(approved.reservations, trip.reservations);
  assert.deepEqual(approved.visitFacts, trip.visitFacts);
  assert.equal(await approveProposal(approved, preview, access), approved);
  const paid = addExpense(approved, dayId, { amountMinor: 637, description: 'Coffee' });
  const restored = undoProposal(paid, { canEdit: true });
  assert.deepEqual(restored.days, trip.days);
  assert.deepEqual(restored.routeData, trip.routeData);
  assert.deepEqual(restored.expenses, paid.expenses);
  assert.deepEqual(restored.visitFacts, trip.visitFacts);
  assert.equal(await approveProposal(restored, preview, access), restored);
  assert.doesNotMatch(JSON.stringify(toBackup(restored)), /checkedAt|forecastSession/);
});

for (const reason of ['rain', 'cancel']) test(reason + ' retains the unaffected stop first when a single skip fits', async () => {
  const { trip, query, dayId, done, lookout, book, dinner } = rainCase();
  const request = { ...query, reason, observed: reason === 'rain', weather: undefined };
  const report = compareDisruption(trip, dayId, request);
  const [first, shorter] = report.options;
  assert.deepEqual(first.operation.skipIds, [book]);
  assert.deepEqual(shorter.operation.skipIds, [lookout, book]);
  assert.ok(shorter.route.walkingMinutes < first.route.walkingMinutes);
  const access = options(report, request);
  const review = await previewProposal(trip, action(trip, first), access);
  const approved = await approveProposal(trip, review, access);
  assert.deepEqual(approved.days[0].visits.map(row => row.visitId), [done, lookout, dinner]);
  assert.deepEqual(pendingVisits(approved).map(row => row.visitId), [book]);
  const late = compareDisruption(trip, dayId, { ...request, delayMinutes: 100 });
  assert.equal(late.options.length, 1);
  assert.deepEqual(late.options[0].operation.skipIds, [lookout, book]);
  assert.deepEqual(late.options[0].route.order, [dinner]);
});

test('a missed fixed stop, unknown connection or protected rest cannot be skipped to invent a route', () => {
  const { trip, dayId, dinner, book, done, lookout, leg } = gallery();
  const query = { ...clock, reason: 'cancel', visitId: book };
  const late = compareDisruption(trip, dayId, { ...query, delayMinutes: 140 });
  assert.equal(late.options.length, 0);
  assert.ok(late.blockers.some(reason => reason.includes('Dinner')));
  for (const visitId of [dinner, done, 'outside']) {
    assert.throws(() => compareDisruption(trip, dayId, { ...query, visitId }), /flexible/i);
  }
  const rest = configureRoute(trip, { stops: [{ visitId: book, breakMinutes: 15 }] });
  assert.throws(() => compareDisruption(rest, dayId, query), /flexible/i);
  const unknown = configureRoute(trip, { legs: [leg(null, dinner, null), leg(lookout, dinner, null)] });
  assert.equal(compareDisruption(unknown, dayId, query).options.length, 0);
});

test('delay and fatigue rank only feasible alternatives and never shorten breaks', () => {
  const { trip, dayId, book, dinner } = gallery();
  const delayed = compareDisruption(trip, dayId, { ...clock, reason: 'delay' });
  assert.equal(delayed.startTime, '18:10');
  assert.ok(delayed.options.length >= 2);
  assert.ok(delayed.options.every(item => item.route.status === 'verified' && item.route.order.includes(dinner)));
  const tired = compareDisruption(trip, dayId, { ...clock, reason: 'fatigue' });
  assert.ok(tired.options[0].route.walkingMinutes < tired.original.walkingMinutes);
  assert.ok(tired.options[0].route.walkingMinutes < tired.options[1].route.walkingMinutes);
  assert.ok(tired.options[0].skipped.length > tired.options[1].skipped.length);
  assert.ok(tired.options.every(item => item.route.walkingMinutes <= tired.original.walkingMinutes));
  const withBreak = configureRoute(trip, { stops: [{ visitId: book, breakMinutes: 5 }] });
  const report = compareDisruption(withBreak, dayId, { ...clock, delayMinutes: 5, reason: 'fatigue' });
  assert.ok(report.options.length);
  assert.ok(report.options.every(item => item.route.timeline.some(row => row.visitId === book && row.breakMinutes === 5)));
  assert.throws(() => compareDisruption(trip, dayId, { ...clock, reason: 'delay', delayMinutes: -1 }));
  assert.throws(() => compareDisruption(trip, dayId, { ...clock, reason: 'delay', baseTime: '23:50' }));
});

test('an outdated manual override explains how to use a fresh rain forecast or confirm observed rain', () => {
  const { trip, query, dayId } = rainCase();
  for (const patch of [{ checkedAt: now - 21600000, rain: 0 }, { period: 'morning' }]) {
    const weather = { ...query.weather, entry: { ...query.weather.entry, ...patch } };
    assert.throws(() => compareDisruption(trip, dayId, { ...query, weather }), /Manual weather is outdated.*Update or remove.*fresh rain forecast/);
    const rain = compareDisruption(trip, dayId, { ...query, weather, observed: true });
    assert.equal(rain.weather.source, 'observed');
  }
});

test('stale, mismatched, forgotten and superseded weather never authorizes the previous plan', async () => {
  const { trip, query, dayId, lookout } = rainCase();
  const report = compareDisruption(trip, dayId, query);
  const preview = await previewProposal(trip, action(trip, report.options[0]), options(report, query));
  for (const weather of [null, { ...query.weather, entry: { ...query.weather.entry, rain: 60 } },
    { ...query.weather, stop: { ...query.weather.stop, visitId: lookout } },
    { ...query.weather, entry: { ...query.weather.entry, checkedAt: now - 21600000 } }]) {
    await assert.rejects(approveProposal(trip, preview, options(report, { ...query, weather })));
  }
  const online = { ...query, weather: { ...query.weather, source: 'online', expiresAt: now + 60000 } };
  const live = compareDisruption(trip, dayId, online);
  const current = await previewProposal(trip, action(trip, live.options[0]), options(live, online));
  await assert.rejects(approveProposal(trip, current, options(live, online, now + 60000)), /weather|forecast/i);
  await assert.rejects(approveProposal(confirmVisit(trip, lookout, { actualDate: trip.startDate }),
    preview, options(report, query)), /changed/);
  const observed = compareDisruption(trip, dayId, { ...query, observed: true, weather: undefined });
  assert.equal(observed.weather.source, 'observed');
});

test('a newer trip takes precedence over old weather details when approving a rain plan', async () => {
  const { trip, query, dayId, book } = rainCase();
  const report = compareDisruption(trip, dayId, query);
  const access = options(report, query);
  const preview = await previewProposal(trip, action(trip, report.options[0]), access);
  await assert.rejects(approveProposal(editVisit(trip, book, { name: 'New name' }), preview, access), /Trip changed/);
  for (const field of ['city', 'name']) {
    // Owner saves can advance the revision without creating a route version.
    const updated = structuredClone(trip);
    updated.days[0].visits.find(item => item.visitId === book)[field] = 'New label';
    updated.revision++;
    await assert.rejects(approveProposal(updated, preview, access), /This replan changed. Compare the day again/);
  }
  await assert.rejects(approveProposal(trip, preview, { ...access, disruption: { query, proof: 'invalid' } }), /replan changed/);
});

function workshopCase(mode) {
  const fixture = gallery();
  const { dayId, book } = fixture;
  let trip = addVisit(fixture.trip, dayId, { name: 'Workshop', durationMinutes: 10, timeZone: 'UTC', mode, estimateMinor: 500 });
  const id = trip.days[0].visits.at(-1).visitId;
  trip = configureRoute(postponeVisit(trip, id), { stops: [{ visitId: id, alwaysOpen: true }] });
  const query = { ...clock, delayMinutes: 10, reason: 'cancel', visitId: book, replacementId: id };
  return { ...fixture, trip, query, id };
}

test('a verified replacement can bridge a missing direct transfer without weakening ordinary recovery', async () => {
  const { trip, query, id, dayId, done, lookout, book, dinner, leg } = workshopCase('walking');
  const candidate = configureRoute(trip, { legs: [leg(null, dinner, null), leg(lookout, dinner, null),
    leg(lookout, id, 5), leg(id, dinner, 5)] });
  const skipped = postponeVisit(candidate, book);
  const ordinary = searchRecovery(skipped, id, { now, preference: 'walking', dayId });
  assert.equal(ordinary.verified.length, 0);
  assert.equal(ordinary.unresolved, true);
  const report = compareDisruption(candidate, dayId, query);
  assert.equal(report.options.length, 1);
  const [option] = report.options;
  assert.equal(option.replacement.visitId, id);
  assert.equal(option.route.status, 'verified');
  assert.deepEqual(option.route.order, [lookout, id, dinner]);
  assert.deepEqual(report.replacementBlockers, []);
  const access = options(report, query);
  const preview = await previewProposal(candidate, action(candidate, option), access);
  const approved = await approveProposal(candidate, preview, access);
  assert.deepEqual(approved.days[0].visits.map(item => item.visitId), [done, lookout, id, dinner]);
  assert.deepEqual(pendingVisits(approved).map(item => item.visitId), [book]);
  assert.deepEqual(approved.reservations, trip.reservations);
  assert.deepEqual(approved.visitFacts, trip.visitFacts);
  assert.deepEqual(undoProposal(approved, { canEdit: true }).days, candidate.days);
});

test('a missing direct transfer never excuses a constraint on the replacement route', () => {
  const { trip, query, id, dayId, lookout, dinner, leg } = workshopCase('walking');
  const candidate = configureRoute(trip, { legs: [leg(null, dinner, null), leg(lookout, dinner, null),
    leg(lookout, id, 5), leg(id, dinner, 5)] });
  for (const [patch, issue] of [
    [{ days: [{ dayId, walkingLimit: 24 }] }, 'Daily walking limit exceeded.'],
    [{ legs: [leg(lookout, id, null)] }, 'Enter the travel mode and minutes to Workshop.'],
    [{ stops: [{ visitId: id, alwaysOpen: false, opens: '08:00', closes: '11:00' }] }, 'Workshop closes too early.'],
    [{ days: [{ dayId, accessible: true }], stops: [{ visitId: id, accessible: false }] }, 'Workshop is inaccessible.'],
    [{ stops: [{ visitId: id, breakMinutes: 90 }] }, 'Late for Dinner'],
    [{ days: [{ dayId, returnTo: 'Station', returnMode: 'walking', returnBy: '20:20' }],
      legs: [leg(dinner, null, 15)] }, 'Late return'],
  ]) {
    const constrained = configureRoute(candidate, patch);
    const report = compareDisruption(constrained, dayId, query);
    assert.equal(report.options.length, 0, issue);
    assert.ok(report.replacementBlockers.some(message => message.includes(issue)), issue);
    const failed = replacementForDay(postponeVisit(constrained, query.visitId), dayId, id, now);
    const middle = failed.rejected.find(slot => slot.order[1] === id);
    assert.ok(!middle.missing.includes('Enter the travel mode and minutes to Dinner.'));
  }
});

test('a disruption ranks a replacement by walking while ordinary recovery still ranks by travel first', () => {
  const { trip, query, id, dayId, lookout, book, dinner, leg } = workshopCase('transit');
  const candidate = configureRoute(trip, { legs: [
    { ...leg(null, id, 10), mode: 'transit', walkingMinutes: 10 }, leg(id, lookout, 15),
    { ...leg(lookout, id, 12), mode: 'transit', walkingMinutes: 0 }, leg(id, dinner, 20),
  ] });
  const skipped = postponeVisit(candidate, book);
  const ordinary = searchRecovery(skipped, id, { now, preference: 'walking' });
  assert.deepEqual(ordinary.verified.map(item => [item.extraTravelMinutes, item.extraWalkingMinutes]), [[10, 10], [12, 0]]);
  assert.equal(replacementForDay(skipped, dayId, id, now).index, 1);
  const [option] = compareDisruption(candidate, dayId, query).options;
  assert.deepEqual(option.route.order, [lookout, id, dinner]);
  assert.equal(option.route.walkingMinutes, 35);
  assert.equal(option.route.travelMinutes, 47);
});

test('an unknown walk cannot displace a replacement slot with complete walking times', () => {
  const { trip, query, id, dayId, lookout, book, dinner, leg } = workshopCase('transit');
  const candidate = configureRoute(trip, { legs: [
    { ...leg(null, id, 10), mode: 'transit', walkingMinutes: null }, leg(id, lookout, 10),
    { ...leg(lookout, id, 12), mode: 'transit', walkingMinutes: 0 }, leg(id, dinner, 20),
  ] });
  const skipped = postponeVisit(candidate, book);
  assert.equal(replacementForDay(skipped, dayId, id, now).index, 1);
  for (const reason of ['cancel', 'rain']) {
    const [choice] = compareDisruption(candidate, dayId, { ...query, reason, observed: true }).options;
    assert.deepEqual(choice.route.order, [lookout, id, dinner]);
    assert.equal(choice.route.walkingMinutes, 35);
  }
  const ordinary = searchRecovery(skipped, id, { now, preference: 'walking', dayId });
  assert.deepEqual(ordinary.verified.map(row => row.extraWalkingMinutes), [null, 0]);
});

test('among equally disruptive choices an unknown walk ranks behind a known walk', () => {
  const { trip, query, id, dayId, lookout, dinner, leg } = workshopCase('transit');
  const candidate = configureRoute(trip, { legs: [
    { ...leg(lookout, id, 12), mode: 'transit', walkingMinutes: null }, leg(id, dinner, 15),
  ] });
  const result = compareDisruption(candidate, dayId, query);
  assert.deepEqual(result.options.map(item => [item.skipped.length, item.route.walkingMinutes]),
    [[1, 35], [1, null], [2, 10]]);
});

test('a cancellation can use an explicitly selected verified pending replacement without touching other days', async () => {
  const fixture = gallery();
  const { dayId, book, dinner, lookout, leg } = fixture;
  let trip = addVisit(fixture.trip, dayId, { name: 'Workshop', durationMinutes: 10, timeZone: 'UTC', mode: 'walking', estimateMinor: 500 });
  const alternate = trip.days[0].visits.at(-1).visitId;
  trip = postponeVisit(trip, alternate);
  trip = configureRoute(trip, { stops: [{ visitId: alternate, alwaysOpen: true }],
    legs: [leg(lookout, alternate, 5), leg(alternate, dinner, 5)] });
  const query = { ...clock, reason: 'cancel', visitId: book, replacementId: alternate };
  const report = compareDisruption(trip, dayId, query);
  const [choice] = report.options;
  assert.equal(choice.replacement?.visitId, alternate);
  const access = options(report, query);
  const preview = await previewProposal(trip, action(trip, choice), access);
  const revised = await approveProposal(trip, preview, access);
  assert.deepEqual(upcomingVisits(revised, revised.days[0]).map(v => v.visitId), [lookout, alternate, dinner]);
  assert.deepEqual(revised.days[1], trip.days[1]);
  assert.deepEqual(pendingVisits(revised).map(v => v.visitId), [book]);
  const forged = structuredClone(choice);
  forged.operation.skipIds.push(dinner);
  await assert.rejects(previewProposal(trip, action(trip, forged), access));
  const noLegs = configureRoute(trip, { legs: [leg(alternate, dinner, null)] });
  const missing = compareDisruption(noLegs, dayId, query);
  assert.ok(missing.options.length && !missing.options.some(item => item.replacement));
  assert.deepEqual(missing.blockers, []);
  assert.ok(missing.replacementBlockers.includes('Enter the travel mode and minutes to Dinner.'));
  assert.deepEqual(missing.replacementBlockers, [...new Set(missing.replacementBlockers)]);
  const closed = configureRoute(trip, {
    stops: [{ visitId: alternate, alwaysOpen: false, opens: '10:00', closes: '14:00' }],
  });
  assert.ok(compareDisruption(closed, dayId, query).replacementBlockers.includes('Workshop closes too early.'));
  assert.deepEqual(report.replacementBlockers, []);
  assert.deepEqual(compareDisruption(noLegs, dayId, { ...query, replacementId: '' }).replacementBlockers, []);
});

test('an empty itinerary cannot be offered as a verified alternative to a sole canceled stop', () => {
  let trip = createTrip({ title: 'One stop', startDate: '2034-06-01', endDate: '2034-06-01', currency: 'EUR' });
  const { dayId } = trip.days[0];
  trip = addVisit(trip, dayId, { name: 'Park', durationMinutes: 30, timeZone: 'UTC', mode: 'walking' });
  const { visitId } = trip.days[0].visits[0];
  trip = configureRoute(trip, { days: [{ dayId, timeZone: 'UTC', origin: 'Station', startTime: '17:20' }],
    stops: [{ visitId, alwaysOpen: true }],
    legs: [{ dayId, mode: 'walking', fromId: null, toId: visitId, minutes: 5 }] });
  const query = { ...clock, reason: 'cancel', visitId };
  assert.equal(compareDisruption(trip, dayId, query).options.length, 0);
  assert.equal(compareDisruption(trip, dayId, { ...query, reason: 'rain', observed: true }).options.length, 0);
  const report = compareDisruption(trip, dayId, { ...clock, reason: 'delay' });
  assert.equal(report.options.length, 1);
  assert.deepEqual(report.options[0].route.order, [visitId]);
  assert.equal(report.options[0].forecast.incomplete, true);
});

test('the comparison rejects a past departure, a finished day and a concurrent payment', async () => {
  const { trip, dayId } = gallery();
  const query = { ...clock, reason: 'delay' };
  const report = compareDisruption(trip, dayId, query);
  const proposal = action(trip, report.options[0]);
  const access = options(report, query);
  const preview = await previewProposal(trip, proposal, access);
  await assert.rejects(approveProposal(trip, preview, options(report, query, now + 51 * 60000)), /passed/);
  const paid = addExpense(trip, dayId, { description: 'Water', amountMinor: 200 });
  await assert.rejects(approveProposal(paid, preview, access), /changed/);
  let completed = trip;
  for (const visit of upcomingVisits(trip, trip.days[0])) {
    completed = confirmVisit(completed, visit.visitId, { actualDate: trip.startDate });
  }
  assert.throws(() => compareDisruption(completed, dayId, query), /unfinished/);
});

for (const example of zones) test('zoned departure and replacement · ' + example.zone + ' · ' + example.at, async () => {
  const { zone, date, baseTime, delayMinutes, start, at, ambiguous } = example;
  const { trip, dayId, visitId, fixed, replacementId } = dayInZone(example);
  const query = { now: Date.parse(example.now), reason: 'cancel', baseTime, delayMinutes, visitId, replacementId };
  const clock = routeClock(trip, trip.days[0], zone);
  const elapsed = clock.at(baseTime) + delayMinutes;
  assert.equal(Date.parse(date + 'T00:00:00Z') + elapsed * 60000, Date.parse(at));
  assert.equal(clock.display(elapsed), start);
  if (ambiguous) assert.throws(() => compareDisruption(trip, dayId, {
    ...query, baseTime: ambiguous, delayMinutes: 0,
  }), /missing or repeated/);
  const report = compareDisruption(trip, dayId, query);
  assert.equal(report.startTime, start);
  const choice = report.options.find(item => item.replacement?.visitId === replacementId);
  assert.deepEqual(choice?.route.order, [replacementId, fixed]);
  const access = options(report, query, query.now);
  const preview = await previewProposal(trip, action(trip, choice), access);
  const changed = await approveProposal(trip, preview, access);
  assert.equal(dayRules(changed, changed.days[0]).startTime, start);
  assert.deepEqual(upcomingVisits(changed, changed.days[0]).map(item => item.visitId), [replacementId, fixed]);
  const after = Date.parse(at) + 60000;
  await assert.rejects(approveProposal(trip, preview, options(report, query, after)), /has passed/);
  for (const reason of ['delay', 'rain', 'fatigue', 'cancel']) {
    assert.throws(() => compareDisruption(trip, dayId, {
      ...query, now: after, reason, observed: true, replacementId: undefined,
    }), /has passed/);
  }
});

test('18:00 in Tokyo has passed at 20:00 on the same local date', () => {
  const example = zones.find(row => row.zone === 'Asia/Tokyo' && row.date === '2034-06-01');
  const { trip, dayId, visitId, replacementId } = dayInZone(example);
  assert.throws(() => compareDisruption(trip, dayId, {
    reason: 'cancel', baseTime: '18:00', now: Date.parse('2034-06-01T11:00Z'), delayMinutes: 0, visitId, replacementId,
  }), /has passed/);
});

for (const kind of ['replanDay', 'delayChoice']) test('a reviewed ' + kind + ' survives a later minute without losing stale-impact checks', async () => {
  const { trip: input, dayId, dinner, book } = gallery();
  const trip = configureRoute(input, { days: [{ dayId, startTime: '17:00' }] });
  const query = { reason: 'delay', baseTime: '17:25', delayMinutes: 20, now: Date.parse('2034-06-01T17:25:49Z') };
  const report = kind === 'replanDay' ? compareDisruption(trip, dayId, query) : compareDelay(trip, dayId, query);
  const original = kind === 'replanDay' ? report.original : report.original.route;
  const choice = report.options.find(row => row.route.order.length === 1);
  const access = minute => ({ now: minute, canEdit: true,
    ...(kind === 'replanDay' && { disruption: { query, proof: report.proof } }) });
  const proposal = action(trip, choice);
  const preview = await previewProposal(trip, proposal, access(query.now));
  const later = access(query.now + 125000);
  const approved = await approveProposal(trip, preview, later);
  assert.equal(dayRules(approved, approved.days[0]).startTime, '17:45');
  assert.deepEqual(upcomingVisits(approved, approved.days[0]).map(item => item.visitId), [dinner]);
  assert.deepEqual(preview.days[0].before.timeline, original.timeline);
  assert.deepEqual(preview.days[0].after.timeline, choice.route.timeline);
  assert.equal(await approveProposal(approved, preview, later), approved);
  const stale = access(Date.parse('2034-06-01T17:46:00Z'));
  await assert.rejects(approveProposal(trip, preview, stale), /has passed/);
  const changed = structuredClone(trip);
  changed.routeData.legs.find(leg => leg.toId === book && leg.dayId === dayId).minutes++;
  await assert.rejects(approveProposal(changed, preview, later), /impact changed/);
  const blocked = structuredClone(trip);
  blocked.routeData.days.find(day => day.dayId === dayId).walkingLimit = 5;
  await assert.rejects(approveProposal(blocked, preview, later), /verified|changed/);
  const tampered = structuredClone(preview);
  tampered.days[0].before.timeline[0].arrival = '00:00';
  await assert.rejects(approveProposal(trip, tampered, later), /impact changed/);
});

test('fresh manual and online readings below the rain threshold give different guidance without authorizing a replan', () => {
  const { trip, dayId, query } = rainCase();
  for (const rain of [0, 5, 39.9]) {
    const weather = { ...query.weather, entry: { ...query.weather.entry, rain } };
    assert.throws(() => compareDisruption(trip, dayId, { ...query, weather }),
      /Manual weather.*40% rain.*Update or remove.*Weather & clothing.*confirm/);
    assert.equal(compareDisruption(trip, dayId, { ...query, weather, observed: true }).weather.source, 'observed');
    const current = { ...weather, source: 'online', expiresAt: now + 3600000 };
    assert.throws(() => compareDisruption(trip, dayId, { ...query, weather: current }),
      { message: 'The open forecast shows less than 40% rain. Confirm that you see rain at this stop to continue.' });
    assert.equal(compareDisruption(trip, dayId, { ...query, weather: current, observed: true }).weather.source, 'observed');
    for (const change of [{ expiresAt: now }, { expiresAt: now + 3600001 }, { source: 'unknown' },
      { stop: { ...current.stop, time: '09:10' } }, { entry: { ...current.entry, period: 'morning' } }]) {
      assert.throws(() => compareDisruption(trip, dayId, { ...query, weather: { ...current, ...change } }),
        /Use a fresh rain forecast/);
    }
  }
  const weather = { ...query.weather, entry: { ...query.weather.entry, rain: 40 } };
  assert.equal(compareDisruption(trip, dayId, { ...query, weather }).weather.rain, 40);
  const online = { ...weather, source: 'online', expiresAt: now + 60000 };
  assert.equal(compareDisruption(trip, dayId, { ...query, weather: online }).weather.rain, 40);
});

test('a finished day reports no unfinished stops when its zone came from visits', () => {
  const { trip, dayId, dinner } = gallery();
  let updated = configureRoute(trip, { days: [{ dayId, timeZone: null }] });
  const [day] = updated.days;
  const query = { ...clock, reason: 'delay' };
  assert.equal(dayRules(updated, day).timeZone, null);
  assert.equal(compareDisruption(updated, dayId, query).zone, 'UTC');
  for (const visit of upcomingVisits(updated, day)) {
    if (visit.visitId !== dinner) updated = confirmVisit(updated, visit.visitId, { actualDate: day.date });
  }
  // A protected booking is still unfinished, even without flexible targets.
  assert.equal(compareDisruption(updated, dayId, query).protected[0].visitId, dinner);
  updated = confirmVisit(updated, dinner, { actualDate: day.date });
  for (const reason of ['delay', 'cancel', 'rain', 'fatigue']) {
    assert.throws(() => compareDisruption(updated, dayId, { ...query, reason }),
      { message: 'This day has no unfinished stops.' });
  }
});

for (const [direct, delayMinutes, expected] of [[20, 0, 20], [null, 0, 25], [20, 85, 30]]) {
  test('fatigue reports the least walking among verified alternatives · ' + expected + ' min', () => {
    const { trip, dayId, dinner } = longerWalks(direct);
    const before = structuredClone(trip);
    const query = { ...clock, delayMinutes, reason: 'fatigue' };
    const report = compareDisruption(trip, dayId, query);
    assert.equal(report.original.status, delayMinutes ? 'blocked' : 'verified');
    assert.equal(report.original.walkingMinutes, 15);
    assert.deepEqual(report.options, []);
    assert.equal(report.minimumExcludedWalk, expected);
    if (direct === null) assert.deepEqual(report.blockers, ['Enter the travel mode and minutes to Dinner.']);
    else if (delayMinutes) assert.ok(report.blockers.some(issue => issue.startsWith('Late for Dinner')));
    else assert.deepEqual(report.blockers, []);
    const more = compareDisruption(trip, dayId, { ...query, reason: 'delay' });
    assert.equal(more.minimumExcludedWalk, null);
    assert.equal(Math.min(...more.options.map(choice => choice.route.walkingMinutes)), expected);
    assert.ok(more.options.every(choice => choice.route.status === 'verified' && choice.route.order.includes(dinner)));
    assert.deepEqual(trip, before);
  });
}

test('fatigue excludes a skip with an unknown walk but retains an explicit zero', async () => {
  const { trip, dayId, book } = transitWalks();
  const query = { ...clock, delayMinutes: 0, reason: 'fatigue' };
  const result = compareDisruption(trip, dayId, query);
  assert.equal(result.original.walkingMinutes, 30);
  assert.deepEqual(result.options.map(item => item.route.walkingMinutes), [0]);
  assert.equal(result.minimumExcludedWalk, null);
  const { options: choices } = compareDisruption(trip, dayId, { ...query, reason: 'cancel', visitId: book });
  const skip = choices.find(choice => choice.skipped.length === 1);
  assert.equal(skip.route.status, 'verified');
  assert.equal(skip.route.travelMinutes, 35);
  assert.equal(skip.route.walkingMinutes, null);
  assert.equal(skip.route.legs.at(-1).walkingMinutes, null);
  await assert.rejects(previewProposal(trip, action(trip, skip), options(result, query)), /replan changed/);
});

test('an unknown walk on the original route cannot exclude known fatigue alternatives', () => {
  const { trip, dayId } = transitWalks({ original: null, skip: 20, direct: 36 });
  const result = compareDisruption(trip, dayId, { ...clock, delayMinutes: 0, reason: 'fatigue' });
  assert.equal(result.original.walkingMinutes, null);
  assert.deepEqual(result.options.map(item => item.route.walkingMinutes), [35, 36]);
  assert.equal(result.minimumExcludedWalk, null);
});

test('an unknown walk on the return affects the whole day and the walking limit', () => {
  const { trip, dayId, dinner, leg, book } = gallery();
  const route = configureRoute(trip, {
    days: [{ dayId, returnTo: 'Station', returnMode: 'train' }],
    legs: [{ ...leg(dinner, null, 10), mode: 'train', walkingMinutes: null }],
  });
  const query = { ...clock, delayMinutes: 0, reason: 'cancel', visitId: book };
  const result = compareDisruption(route, dayId, query);
  assert.equal(result.original.walkingMinutes, null);
  assert.equal(result.original.travelMinutes, 50);
  assert.equal(result.options.length, 2);
  assert.ok(result.options.every(choice => choice.route.walkingMinutes === null));
  const fatigue = compareDisruption(route, dayId, { ...query, reason: 'fatigue' });
  assert.deepEqual(fatigue.options, []);
  assert.ok(fatigue.blockers.some(message => message.includes('walking minutes')));
  assert.equal(fatigue.minimumExcludedWalk, null);
  const limited = configureRoute(route, { days: [{ dayId, walkingLimit: 36 }] });
  const constrained = compareDisruption(limited, dayId, query);
  assert.ok(constrained.original.blockers.includes('Daily walking limit exceeded.'));
  assert.deepEqual(constrained.options, []);
  assert.ok(constrained.blockers.some(message => message.includes('walking limit')));
});

test('a delay walking preference ranks an unknown walk after a known walk', () => {
  const { trip, dayId } = transitWalks({ skip: 4, direct: null });
  const result = compareDelay(trip, dayId, { ...clock, delayMinutes: 0, goal: 'walk' });
  assert.equal(result.recommended, 'keep');
  assert.deepEqual(result.options.map(item => item.walkingMinutes), [null, 19]);
});

test('fatigue avoids a walking warning for equal, shorter, unavailable or incomparable routes', () => {
  const query = { ...clock, delayMinutes: 0, reason: 'fatigue' };
  for (const direct of [15, 8]) {
    const { trip, dayId } = longerWalks(direct);
    const result = compareDisruption(trip, dayId, query);
    assert.deepEqual(result.options.map(option => option.route.walkingMinutes), [direct]);
    assert.equal(result.minimumExcludedWalk, null);
  }
  const { trip, dayId, book, dinner, leg } = longerWalks(null);
  const none = configureRoute(trip, { legs: [leg(null, book, null), leg(null, dinner, null)] });
  const unavailable = compareDisruption(none, dayId, query);
  assert.deepEqual(unavailable.options, []);
  assert.ok(unavailable.blockers.length);
  assert.equal(unavailable.minimumExcludedWalk, null);
  const unknown = configureRoute(trip, { legs: [leg(book, dinner, null)] });
  const incomparable = compareDisruption(unknown, dayId, query);
  assert.equal(incomparable.original.walkingMinutes, null);
  assert.ok(incomparable.options.length);
  assert.equal(incomparable.minimumExcludedWalk, null);
});
