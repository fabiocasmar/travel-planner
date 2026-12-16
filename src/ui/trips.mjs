import { renderDirections } from './transport.mjs';
import { addExpense, addVisit, changeTravelMode, createTrip, parseAmount, updateTrip } from '../domain/trips.mjs';
import { button, decimal, editor, el, field, money, select } from './controls.mjs';

const parts = text => text ? text.split(',').map(value => value.trim()) : [];
const personNames = trip => trip.participants.map(({ id, name }, i) => [id, name || 'Traveler ' + (i + 1)]);

export function tripForm(trip, idea, save, preferences) {
  const currency = field('Currency', 'currency', trip?.currency, { maxLength: 3 });
  currency.querySelector('input').setAttribute('list', 'currencies');
  const people = field('Travelers', 'travelers', trip?.participants.map(p => p.name).join(', '),
    { placeholder: 'Names, separated by commas' });
  const inputs = [
    field('Trip name', 'title', trip?.title, { maxLength: 200, required: idea }),
    field('Destinations', 'destinations', trip?.destinations.join(', '), { placeholder: 'Cities, separated by commas' }),
    field('Start date', 'startDate', trip?.startDate, { type: 'date' }),
    field('End date', 'endDate', trip?.endDate, { type: 'date' }),
    currency,
    field('Budget', 'budget', decimal(trip?.budgetMinor, trip?.currency), { inputMode: 'decimal' }),
    people,
  ];
  people.className = 'wide';
  const chooser = el('div', null, 'wide');
  const selected = trip ? () => ({}) : preferences.setupSelection(chooser);
  if (chooser.hasChildNodes()) inputs.push(chooser);
  const title = trip ? 'Edit trip' : idea ? 'Save an idea' : 'Create my trip';
  const submit = trip ? 'Save changes' : idea ? 'Save idea' : 'Create trip';
  editor(title, submit, inputs, data => {
    const currency = data.currency.trim().toUpperCase();
    const input = {
      title: data.title, destinations: parts(data.destinations), startDate: data.startDate, endDate: data.endDate,
      currency, budgetMinor: data.budget.trim() ? parseAmount(data.budget, currency) : null,
      participants: parts(data.travelers),
    };
    return save(trip ? updateTrip(trip, input) : createTrip(input), 0, selected());
  });
}

function visitForm(trip, day, save) {
  const zone = field('Time zone', 'timeZone');
  zone.querySelector('input').setAttribute('list', 'zones');
  editor('Add activity', 'Save activity', [
    field('Activity name', 'name', '', { required: true, maxLength: 200 }),
    field('Location', 'location'), field('City', 'city'), zone,
  ], data => save(addVisit(trip, day.dayId, data)));
}

function expenseForm(trip, day, save) {
  const people = personNames(trip);
  editor('Add expense · ' + trip.currency, 'Save expense', [
    field('Description', 'description', '', { required: true }),
    field('Amount', 'amount', '', { required: true, inputMode: 'decimal' }),
    select('Paid by', 'payerId', people), select('Budget owner', 'budgetOwnerId', people),
    field('Payment date', 'date', day.date, { type: 'date', required: true }),
  ], data => save(addExpense(trip, day.dayId, { ...data, amountMinor: parseAmount(data.amount, trip.currency) })));
}

function section(heading, action) {
  const panel = el('section', null, 'panel');
  const header = el('div', null, 'row');
  header.append(el('h2', heading));
  if (action) header.append(action);
  panel.append(header);
  return panel;
}

export function showTrip(container, trip, index, { home, save, remove, download, preferences }) {
  const day = trip.days[index];
  const destination = trip.destinations.join(' · ');
  const people = new Map(personNames(trip));
  const summary = [destination, trip.days.length ? trip.startDate + ' – ' + trip.endDate : 'No dates yet',
    people.size === 1 ? '1 traveler' : people.size + ' travelers',
    trip.budgetMinor == null ? trip.currency : money(trip.budgetMinor, trip.currency) + ' budget'];
  const actions = el('div', null, 'actions tools');
  actions.append(button('My trips', home, 'quiet back'),
    button('Edit trip', () => tripForm(trip, false, save)),
    button('Trip preferences', () => preferences.editTrip(trip.tripId), 'quiet'),
    button('Download backup', download, 'quiet'),
    button('Delete trip', () => editor('Delete trip?', 'Confirm deletion', [
      el('p', 'This removes the trip and all its activities and expenses from this browser.', 'wide'),
    ], remove), 'quiet danger'));
  container.replaceChildren(actions, el('p', summary.filter(Boolean).join('  ·  '), 'summary'));
  if (!day) {
    container.append(el('p', 'Your idea is saved. Choose Edit trip to add dates and plan your days.', 'panel'));
    return;
  }

  const picker = select('Trip day', 'day', trip.days.map(d => [d.offset, 'Day ' + (d.offset + 1) + ' · ' + d.date]), index);
  picker.querySelector('select').onchange = e => {
    showTrip(container, trip, Number(e.target.value), { home, save, remove, download, preferences });
    container.querySelector('select[name=day]').focus();
  };
  picker.className = 'picker';
  container.append(picker);
  const persist = next => save(next, index);
  const grid = el('div', null, 'agenda');
  const visits = section('Itinerary', button('Add activity', () => visitForm(trip, day, persist), ''));
  const stops = el('ol');
  let previous;
  for (const visit of day.visits) {
    const row = el('li');
    const label = el('div');
    label.append(el('strong', visit.name), el('small', [visit.location, visit.city, visit.timeZone].filter(Boolean).join(' · ')));
    if (previous || visit.mode) {
      label.append(renderDirections(visit, previous, trip,
        mode => persist(changeTravelMode(trip, visit.visitId, mode))));
    }
    previous = visit;
    row.append(label);
    stops.append(row);
  }
  visits.append(stops.children.length ? stops : el('p', 'This day is open.'));
  const expenses = section('Expenses', trip.currency && button('Add expense', () => expenseForm(trip, day, persist)));
  const charges = el('ul');
  for (const expense of trip.expenses.filter(item => item.dayId === day.dayId)) {
    const row = el('li');
    const label = el('div');
    label.append(el('strong', expense.description), el('small', 'Paid by ' + people.get(expense.payerId)
      + ' · Budget of ' + people.get(expense.budgetOwnerId)));
    row.append(label, el('span', money(expense.amountMinor, trip.currency)));
    charges.append(row);
  }
  expenses.append(charges.children.length ? charges :
    el('p', trip.currency ? 'No expenses for this day.' : 'Choose a currency in Edit trip to record expenses.'));
  grid.append(visits, expenses);
  container.append(grid);
}
