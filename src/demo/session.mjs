import { copyTemplate } from '../domain/copy-template.mjs';
import { splitEqually } from '../domain/ledger.mjs';
import { addExpense, updateTrip } from '../domain/trips.mjs';
import { confirmVisit, moveVisit } from '../domain/visits.mjs';

const routes = [
  ['Briar Quay', 'Tide clock gallery', 'Pier picnic', 'Lantern lookout', 'Floating market'],
  ['Ember Ridge', 'Rain garden', 'Orchard picnic', 'Sundial lookout', 'Cloudberry trail'],
];
export const lunchOptions = Object.freeze([3001, 2400, 4200]);

function expense(trip, description, amountMinor, payer, category) {
  const travelers = trip.participants.map(row => row.id);
  return addExpense(trip, trip.days[0].dayId, {
    description, category, amountMinor, payerId: travelers[payer],
    allocations: splitEqually(amountMinor, travelers), beneficiaryIds: travelers, reimburse: true,
  });
}

function seed([title, first, lunch, lookout, market]) {
  const stop = (name, kind = 'visit') => ({ name, kind, city: title });
  const template = {
    kind: 'itinerary-template', schemaVersion: 3, title, attribution: 'Travel Planner',
    days: [
      { offset: 0, stops: [stop(first), stop(lunch, 'meal'), stop(lookout)] },
      { offset: 1, stops: [stop(market)] },
    ],
  };
  const plan = copyTemplate(template, { participants: ['Kite', 'Wren', 'Finch'], startDate: '2036-05-16' });
  const trip = updateTrip(plan, { currency: 'EUR', budgetMinor: 9000 });
  return { trip: expense(trip, 'Tram tickets', 1800, 0, 'Transport'), stage: 0, payer: 1, amount: lunchOptions[0] };
}

// No shared store or asynchronous writes. Replacing this graph removes every
// demo edit, including unfinished choices on the other itinerary.
export function createDemo() {
  return { selected: 0, trips: routes.map(seed) };
}

export function updateDemo(state, { type, value }) {
  if (type === 'reset') return createDemo();
  if (type === 'trip' && Number.isInteger(value) && state.trips[value]) return { ...state, selected: value };
  const row = state.trips[state.selected];
  const { trip, stage, payer, amount } = row;
  const [today, tomorrow] = trip.days;
  let change;
  if (type === 'move' && stage === 0) {
    change = { stage: 1, trip: moveVisit(trip, today.visits[2].visitId, tomorrow.dayId) };
  } else if (type === 'visit' && stage === 1) {
    change = { stage: 2, trip: confirmVisit(trip, today.visits[0].visitId, { actualDate: today.date }) };
  } else if (type === 'payer' && stage === 2 && Number.isInteger(value) && trip.participants[value]) {
    change = { payer: value };
  } else if (type === 'amount' && stage === 2 && lunchOptions.includes(value)) {
    change = { amount: value };
  } else if (type === 'split' && stage === 2) {
    change = { stage: 3, trip: expense(trip, 'Shared lunch', amount, payer, 'Meals') };
  } else throw new TypeError('Invalid demo action.');
  const trips = state.trips.slice();
  trips[state.selected] = { ...row, ...change };
  return { ...state, trips };
}
