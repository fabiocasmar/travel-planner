import { chooseLanguage, t } from '../i18n/language.mjs';
import { demo } from '../i18n/demo.mjs';
import { ledgerSummary, splitEqually } from '../domain/ledger.mjs';
import { createDemo, lunchOptions, updateDemo } from './session.mjs';

const byId = id => document.getElementById(id);
let session = createDemo();
let amountFormat, dateFormat;
const money = minor => amountFormat.format(minor / 100);
const active = () => session.trips[session.selected];

function element(tag, text, style) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
}

function options(menu, labels, value) {
  menu.replaceChildren(...labels.map(([key, name]) => new Option(name, key)));
  menu.value = value;
}

function picker(id, label, entries, value) {
  const wrapper = element('label', t(label));
  const menu = element('select');
  menu.id = id;
  menu.autocomplete = 'off';
  options(menu, entries, value);
  menu.onchange = () => {
    session = updateDemo(session, { type: id, value: Number(menu.value) });
    showShares();
  };
  wrapper.append(menu);
  return wrapper;
}

function showShares() {
  const { trip, amount } = active();
  const shares = splitEqually(amount, trip.participants.map(person => person.id));
  byId('shares').replaceChildren(...shares.map((item, i) => {
    const chip = element('span', trip.participants[i].name + ' ');
    const value = element('strong', money(item.amountMinor));
    value.dataset.money = '';
    chip.append(value);
    return chip;
  }));
}

// On narrow screens the lunch controls can replace the previous button
// under the pointer. Guard their labels too, without disabling keyboard use.
function guardRepeatTap(button, event, lunch) {
  if (!event.detail) return;
  button.setAttribute('aria-disabled', 'true');
  const holdFocus = press => press.preventDefault();
  button.onpointerdown = holdFocus;
  if (lunch) {
    lunch.classList.add('guarded');
    lunch.onpointerdown = holdFocus;
  }
  const resume = () => {
    clearTimeout(timer);
    button.removeAttribute('aria-disabled');
    button.onpointerdown = button.onkeydown = null;
    if (lunch) {
      lunch.classList.remove('guarded');
      lunch.onpointerdown = null;
    }
  };
  const timer = setTimeout(resume, 500);
  button.onkeydown = resume;
}

function showGuide() {
  const { stage, trip, payer, amount } = active();
  const [first, next] = trip.days;
  const guide = byId('guide');
  const steps = element('div', null, 'steps');
  const progress = stage === 3 ? t('3 of 3 complete') : t('Step {0} of 3', stage + 1);
  steps.append(element('strong', progress));
  for (let i = 0; i < 3; i++) steps.append(element('span', '', i <= stage ? 'active' : ''));
  const description = element('div', null, 'instructions');
  const title = element('h2', t(['Make time for the view', 'Record a visit', 'Split lunch three ways', 'Walkthrough complete'][stage]));
  title.id = 'step-title';
  title.tabIndex = -1;
  let detail;
  if (stage === 0) detail = t('Move {0} to the end of day 2, after {1}.', t(first.visits[2].name), t(next.visits[0].name));
  if (stage === 1) detail = t('{0} is now on day 2. Mark your first stop, {1}, as visited.', t(next.visits.at(-1).name), t(first.visits[0].name));
  if (stage === 2) detail = t('Choose a sample total and payer. Any extra cent goes to the first traveler.');
  if (stage === 3) detail = t('You moved a stop, recorded a visit and split lunch. Check the balances below or try another route.');
  description.append(steps, title, element('p', detail));
  const action = element('button', t(['Move to day 2', 'Mark as visited', 'Save lunch split', 'Try the other trip'][stage]));
  action.type = 'button';
  action.onclick = event => {
    if (!action.isConnected || action.hasAttribute('aria-disabled')) return;
    session = updateDemo(session, { type: ['move', 'visit', 'split', 'trip'][stage], value: 1 - session.selected });
    render();
    guardRepeatTap(guide.querySelector('button'), event, guide.querySelector('.lunch'));
    byId('step-title').focus();
  };
  guide.replaceChildren(description);
  if (stage === 2) {
    const controls = element('div', null, 'lunch');
    const shares = element('div');
    shares.id = 'shares';
    shares.setAttribute('role', 'group');
    shares.setAttribute('aria-label', t('Lunch shares'));
    shares.setAttribute('aria-live', 'polite');
    controls.append(picker('amount', 'Lunch total', lunchOptions.map(n => [n, money(n)]), amount),
      picker('payer', 'Paid by', trip.participants.map(({ name }, i) => [i, name]), payer), shares);
    guide.append(controls);
    showShares();
  }
  guide.append(action);
}

function showRoute() {
  const { trip, stage } = active();
  const meals = new Set(trip.routeData.stops.filter(row => row.meal).map(row => row.visitId));
  byId('route').replaceChildren(...trip.days.map(day => {
    const block = element('article');
    block.dataset.day = day.offset + 1;
    const heading = element('h3', t('Day {0}', day.offset + 1));
    heading.append(element('span', dateFormat.format(new Date(day.date + 'T00:00:00Z'))));
    const list = element('ol');
    for (const [index, stop] of day.visits.entries()) {
      const row = element('li');
      const visited = trip.visitFacts?.some(fact => fact.visitId === stop.visitId);
      const moved = stage > 0 && day.offset === 1 && index === day.visits.length - 1;
      const badge = visited ? 'Visited' : moved ? 'Moved' : meals.has(stop.visitId) ? 'Meal' : null;
      const marker = element('span', visited ? '✓' : index + 1, visited ? 'dot visited' : 'dot');
      marker.setAttribute('aria-hidden', 'true');
      row.append(marker, element('span', t(stop.name)));
      if (badge) row.append(element('small', t(badge), 'flag'));
      list.append(row);
    }
    block.append(heading, list);
    return block;
  }));
}

function showLedger() {
  const { trip } = active();
  const summary = ledgerSummary(trip);
  const top = element('div', null, 'total');
  const spent = element('strong', money(summary.spentMinor));
  spent.id = 'spent';
  top.append(element('span', t('Total spent')), spent,
    element('p', t('{0} left of {1}', money(summary.remainingMinor), money(trip.budgetMinor))));
  const receipts = element('ul');
  receipts.id = 'expenses';
  for (const expense of trip.expenses) {
    const payer = trip.participants.find(person => person.id === expense.payerId);
    const row = element('li');
    const detail = element('div', t(expense.description));
    detail.append(element('small', t('Paid by {0}', payer.name)));
    row.append(detail, element('strong', money(expense.amountMinor)));
    receipts.append(row);
  }
  const balances = element('ul');
  balances.id = 'balances';
  for (const person of summary.participants) {
    const delta = person.paidMinor - person.spentMinor;
    const row = element('li');
    const detail = element('div', person.name);
    detail.append(element('small', t('Paid {0} · Share {1}', money(person.paidMinor), money(person.spentMinor))));
    row.append(detail, element('strong', delta ? t(delta > 0 ? 'Gets back {0}' : 'Owes {0}', money(Math.abs(delta))) : t('Even'),
      delta < 0 ? 'owes' : 'credit'));
    balances.append(row);
  }
  byId('ledger').replaceChildren(top, receipts, element('h3', t('Balances')), balances, element('small', t('No payment is made.')));
}

function render() {
  byId('title').textContent = t(active().trip.title);
  options(byId('trip'), session.trips.map(({ trip }, i) => [i, t(trip.title)]), session.selected);
  showGuide();
  showRoute();
  showLedger();
}

function language(value) {
  chooseLanguage(value, demo);
  document.documentElement.lang = byId('language').value = value;
  const locale = value === 'es' ? 'es-ES' : 'en-IE';
  amountFormat = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  dateFormat = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  document.title = t('Guided demo · Travel Planner');
  byId('language').setAttribute('aria-label', t('Language'));
  for (const node of document.querySelectorAll('[data-label]')) node.textContent = t(node.dataset.label);
  byId('status').textContent = '';
  render();
}

byId('trip').onchange = event => {
  session = updateDemo(session, { type: 'trip', value: Number(event.target.value) });
  render();
  byId('status').textContent = byId('step-title').textContent;
};
byId('reset').onclick = event => {
  if (event.currentTarget.hasAttribute('aria-disabled')) return;
  session = updateDemo(session, { type: 'reset' });
  render();
  byId('status').replaceChildren(t('Both demo trips have been reset.'));
  guardRepeatTap(event.currentTarget, event);
  byId('reset').focus();
};
byId('language').onchange = event => language(event.target.value);
language('en');
