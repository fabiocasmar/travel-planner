import { planningOf, stages } from './trips.mjs';

const titles = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const fold = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function stageOrder(trip) {
  const { archived, stage } = planningOf(trip);
  return archived ? stages.length : stages.indexOf(stage);
}

function matches(trip, filter, today) {
  const { archived, stage } = planningOf(trip);
  if (filter === 'all') return true;
  if (archived) return filter === 'archived';
  if (filter === 'completed') return stage === 'Completed';
  if (filter === 'undated') return !trip.startDate;
  if (stage === 'Completed' || !trip.startDate) return false;
  const lastDay = trip.endDate || trip.startDate;
  return filter === (lastDay < today ? 'past' : 'upcoming');
}

function byDeparture(a, b) {
  if (!a.startDate || !b.startDate) return Number(!a.startDate) - Number(!b.startDate);
  return a.startDate.localeCompare(b.startDate);
}

// Use only fields common to saved trips and compact owner summaries.
// A server from an older installation can still omit destinations.
export function visibleTrips(trips, { query = '', filter = 'all', sort = 'stage', today }) {
  const term = fold(query.trim());
  return trips.filter(trip => matches(trip, filter, today) && (!term || fold(trip.title).includes(term)
    || trip.destinations?.some(place => fold(place).includes(term))))
    .sort((a, b) => {
      if (sort === 'stage' && stageOrder(a) !== stageOrder(b)) return stageOrder(a) - stageOrder(b);
      const byTitle = titles.compare(a.title, b.title);
      const order = sort === 'title' ? byTitle || byDeparture(a, b) : byDeparture(a, b) || byTitle;
      return order || a.tripId.localeCompare(b.tripId);
    });
}

// Both operands are ISO calendar labels. UTC subtraction counts even short
// and long days around local clock changes as a single calendar day.
export function departures(trips, today) {
  return visibleTrips(trips, { filter: 'upcoming', sort: 'departure', today })
    .filter(trip => trip.startDate >= today)
    .map(trip => ({ trip, days: (Date.parse(trip.startDate) - Date.parse(today)) / 86400000 }));
}
