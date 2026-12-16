import assert from 'node:assert/strict';
import test from 'node:test';
import { addExpense, addVisit, createTrip, fromBackup, toBackup, updateTrip, validateTrip } from '../src/domain/trips.mjs';
import { datedCopy, dateImpact, nextAdventure, planningOf, setPlanning, stages } from '../src/domain/ideas.mjs';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';

const details = {
  stage: 'Exploring', archived: false, timeWindow: 'Late winter', notes: 'Quiet mornings',
};
const idea = () => createTrip({
  title: 'On the coast', destinations: ['Port', 'Bay'], relativeDays: 3, planning: details,
  currency: 'EUR', budgetMinor: 20000, participants: ['A', 'B'],
});

test('relative days preserve places, offsets and notes across edits and backup', () => {
  const original = idea();
  assert.deepEqual(original.days.map(d => [d.offset, d.date]), [[0, ''], [1, ''], [2, '']]);
  const day = original.days[1];
  const draft = addVisit(original, day.dayId, { name: 'Pier', location: 'Harbor' });
  const longer = updateTrip(draft, { relativeDays: 5 });
  assert.equal(longer.days.length, 5);
  assert.equal(longer.days[1].dayId, day.dayId);
  assert.equal(longer.routeRevision, draft.routeRevision + 1);
  assert.deepEqual(fromBackup(toBackup(longer)), longer);
  assert.equal(planningOf(longer).notes, 'Quiet mornings');
  assert.throws(() => updateTrip(draft, { relativeDays: 1 }), /shorten/i);
  assert.throws(() => addExpense(draft, day.dayId, { amountMinor: 1, date: '2032-02-01', description: 'Meal' }));
  for (const relativeDays of [-1, 0.5, 50000, '3']) {
    assert.throws(() => updateTrip(draft, { relativeDays }));
  }
  const invalid = structuredClone(longer);
  invalid.days[0].date = '2032-02-01';
  assert.throws(() => validateTrip(invalid));
});

test('adding a start date preserves the undated source and maps days through a leap day', async () => {
  const draft = idea();
  const original = addVisit(draft, draft.days[2].dayId, { name: 'Museum', timeZone: 'Europe/Paris' });
  const saved = structuredClone(original);
  const copy = await datedCopy(original, { startDate: '2032-02-28' });
  assert.deepEqual(copy.days.map(d => d.date), ['2032-02-28', '2032-02-29', '2032-03-01']);
  assert.notEqual(copy.tripId, original.tripId);
  assert.notEqual(copy.days[2].dayId, original.days[2].dayId);
  const stop = copy.days[2].visits[0];
  assert.notEqual(stop.visitId, original.days[2].visits[0].visitId);
  assert.equal(stop.placeId, original.days[2].visits[0].placeId);
  assert.equal(stop.timeZone, 'Europe/Paris');
  assert.equal(copy.budgetMinor, 20000);
  assert.deepEqual(planningOf(copy), { ...details, stage: 'Planning' });
  assert.equal(copy.revision, 0);
  assert.deepEqual(copy.expenses, []);
  assert.deepEqual(original, saved);
  await assert.rejects(datedCopy(original, { startDate: '2032-02-28', endDate: '2032-02-29' }), /shorten/i);
  await assert.rejects(datedCopy(original, { startDate: '2031-02-29' }));
  await assert.rejects(datedCopy(copy, { startDate: '2032-02-28' }));
});

test('a repeated conversion targets the same insert-only key without overwriting edits', async () => {
  const db = createMemoryTripStorage();
  const source = await db.saveTrip(idea());
  const first = await datedCopy(source, { startDate: '2030-03-01' });
  const stored = await db.saveTrip(first);
  await db.saveTrip(updateTrip(stored, { title: 'Changed' }), stored.revision);
  const retry = await datedCopy(await db.loadTrip(source.tripId), {
    startDate: '2030-03-01', endDate: '2030-03-03',
  });
  assert.equal(retry.tripId, first.tripId);
  await assert.rejects(db.saveTrip(retry));
  assert.equal((await db.loadTrip(first.tripId)).title, 'Changed');
  assert.equal((await db.listTrips()).length, 2);
  assert.notEqual((await datedCopy(source, { startDate: '2030-03-02' })).tripId, first.tripId);
  assert.notEqual((await datedCopy(idea(), { startDate: '2030-03-01' })).tripId, first.tripId);
});

test('title-only and legacy drafts have no invented dates, stage changes are explicit and reversible', () => {
  const original = createTrip({ title: 'Later' });
  delete original.planning;
  assert.deepEqual(fromBackup(toBackup(original)), original);
  assert.equal(planningOf(original).stage, 'Dreaming');
  let changed = original;
  for (const stage of [...stages, 'Dreaming']) {
    changed = setPlanning(changed, { stage });
    assert.equal(changed.planning.stage, stage);
    assert.equal(changed.startDate, '');
    assert.equal(changed.budgetMinor, null);
    assert.equal(changed.routeRevision, original.routeRevision);
  }
  for (const patch of [{ stage: 'unrecognized' }, { notes: 20 }, { timeWindow: {} },
    { archived: 1 }, { unknown: true }, { notes: 'a'.repeat(4001) }]) {
    assert.throws(() => setPlanning(original, patch));
  }
});

test('date preview lists affected days, fixed stops and the budget period before a change', () => {
  const before = createTrip({ title: 'Walks', startDate: '2030-03-01', endDate: '2030-03-02',
    currency: 'JPY', budgetMinor: 6000 });
  const after = updateTrip(before, { startDate: '2030-03-02', endDate: '2030-03-04' });
  before.days[0].visits = [{ name: 'Gallery', fixed: true }, { name: 'Park' }];
  const impact = dateImpact(before, after);
  assert.deepEqual(impact.days.map(d => [d.before, d.after]), [
    ['2030-03-01', '2030-03-02'], ['2030-03-02', '2030-03-03'], [null, '2030-03-04'],
  ]);
  assert.deepEqual(impact.days[0].fixed, ['Gallery']);
  assert.deepEqual(impact.budget, { before: '2030-03-01 – 2030-03-02', after: '2030-03-02 – 2030-03-04' });
  assert.deepEqual(dateImpact(before, before).days, []);
});

test('a new adventure and archive changes leave other drafts and completed trips intact', async () => {
  const db = createMemoryTripStorage();
  const draft = await db.saveTrip(idea());
  const active = await datedCopy(draft, { startDate: '2032-01-01' });
  const done = await db.saveTrip(setPlanning(active, { stage: 'Completed' }));
  assert.throws(() => nextAdventure(draft, 'Not finished'));
  const next = await db.saveTrip(nextAdventure(done, 'New plans'));
  assert.equal(next.title, 'New plans');
  assert.equal(next.startDate, '');
  assert.equal(next.budgetMinor, null);
  assert.deepEqual(next.destinations, []);
  assert.deepEqual(next.expenses, []);
  const archived = await db.saveTrip(setPlanning(draft, { archived: true }), draft.revision);
  assert.equal(archived.planning.archived, true);
  assert.equal(setPlanning(archived, { archived: false }).planning.stage, 'Exploring');
  await db.deleteTrip(draft.tripId, archived.revision);
  assert.deepEqual(await db.listTrips(), [done, next]);
});
