import { assignedCountry, validateJournal } from './journal.mjs';
import { netExpenses } from './reserved-stops.mjs';
import { planningOf } from './trips.mjs';

export const maxHistoryTrips = 12;

// Only selection errors can be corrected without reopening the journal.
// A malformed record can also raise TypeError and must invalidate the view.
export class StatisticsSelectionError extends TypeError {}

function visitsOf(trip) {
  const facts = new Map(trip.visitFacts?.map(fact => [fact.visitId, fact.actualDate]));
  const confirmed = [];
  for (const { visitId, placeId, name, city } of [...trip.days.flatMap(day => day.visits), ...(trip.pendingVisits ?? [])]) {
    const date = facts.get(visitId);
    if (date) confirmed.push({ visitId, placeId, name, city, date });
  }
  return confirmed.sort((a, b) => a.date.localeCompare(b.date));
}

function counts(visits) {
  return {
    confirmedVisits: visits.length,
    distinctPlaces: new Set(visits.map(visit => visit.placeId)).size,
    visitDays: new Set(visits.map(visit => visit.date)).size,
  };
}

// The download is built directly from confirmed records. It cannot include
// journal data, labels, actual dates, individual IDs or financial details.
export function redactedRecap(trip) {
  return counts(visitsOf(trip));
}

export function recap(trip, journal) {
  if (validateJournal(journal).tripId !== trip.tripId) throw new TypeError('Choose the journal for this trip.');
  const visits = visitsOf(trip);
  const byId = new Map(visits.map(visit => [visit.visitId, visit]));
  for (const entry of journal.entries) {
    const visit = byId.get(entry.visitId);
    if (!visit || visit.date !== entry.date) continue;
    if (entry.favorite) visit.favorite = true;
    if (assignedCountry(entry.country)) visit.country = entry.country;
  }
  const { distinctPlaces: places, visitDays: days } = counts(visits);
  const favorites = new Set(visits.filter(visit => visit.favorite).map(visit => visit.placeId)).size;
  const countries = [...new Set(visits.map(visit => visit.country).filter(Boolean))].sort();
  const spentMinor = netExpenses(trip).reduce((total, expense) => total + expense.amountMinor, 0);
  return { visits, places, days, favorites, countries, spentMinor, currency: trip.currency };
}

export function personalStats(sources) {
  if (!sources.length || sources.length > maxHistoryTrips
      || new Set(sources.map(item => item.trip.tripId)).size !== sources.length
      || sources.some(item => planningOf(item.trip).stage !== 'Completed')) {
    throw new StatisticsSelectionError('Choose different completed trips for your statistics.');
  }
  const visits = [], spending = new Map();
  let unknownCurrency = 0;
  for (const { trip, journal } of sources) {
    const report = recap(trip, journal);
    visits.push(...report.visits);
    if (!trip.currency) unknownCurrency++;
    else {
      const total = (spending.get(trip.currency) ?? 0) + report.spentMinor;
      if (!Number.isSafeInteger(total)) throw new StatisticsSelectionError('Combined spending is too large. Choose fewer trips.');
      spending.set(trip.currency, total);
    }
  }
  const { distinctPlaces: places, visitDays: days } = counts(visits);
  return {
    trips: sources.length, visits: visits.length, days, places, unknownCurrency,
    favorites: new Set(visits.filter(visit => visit.favorite).map(visit => visit.placeId)).size,
    missingCountries: visits.filter(visit => !visit.country).length,
    countries: [...new Set(visits.map(visit => visit.country).filter(Boolean))].sort(),
    spending: [...spending].map(([currency, amountMinor]) => ({ currency, amountMinor })),
  };
}
