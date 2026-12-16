import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { endDateFor, toBackup, updateTrip, validateTrip } from '../src/domain/trips.mjs';
import { configureRoute } from '../src/domain/routes.mjs';
import { gallery } from '../tests/delay-fixture.mjs';
import { bookshop } from '../tests/recovery-fixture.mjs';

// Generate fresh, synthetic copies a week ahead so any device can use the
// fixtures without changing its clock. No user storage or accounts are read.
export function pilotCases(now = Date.now()) {
  const startDate = new Date(now + 7 * 86400000).toISOString().slice(0, 10);
  const shift = trip => updateTrip(trip, { startDate, endDate: endDateFor(startDate, trip.days.length) });
  const dinner = shift(gallery().trip);
  for (const fact of dinner.visitFacts) fact.actualDate = fact.plannedDate = startDate;
  for (const record of dinner.reservations) {
    record.date = startDate;
    record.providerReference = '';
  }
  const fieldTrip = shift(bookshop({ flexible: true }).trip);
  // The first day starts after closing, so the missed visit cannot fit there.
  const rest = configureRoute(fieldTrip, { days: [{ dayId: fieldTrip.days[0].dayId, startTime: '19:00' }] });
  return { dinner: validateTrip(dinner), rest };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const folder = join(root, '.private');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const output = mkdtempSync(join(folder, 'mobile-pilot-'));
  for (const [label, trip] of Object.entries(pilotCases())) {
    const path = join(output, label + '.json');
    writeFileSync(path, JSON.stringify(toBackup(trip)), { flag: 'wx', mode: 0o600 });
    console.log(relative(root, path));
  }
}
