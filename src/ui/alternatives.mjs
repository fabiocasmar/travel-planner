import { comparePlans, maxPlans, planChoices } from '../domain/alternatives.mjs';
import { hasContactDetails } from '../domain/copy-template.mjs';
import { categoryLabels } from '../domain/scenarios.mjs';
import { copyName, hasBookingReference } from '../domain/ideas.mjs';
import { preferenceLabels } from '../domain/preferences.mjs';
import { calendarDate, decimalText, feedback, locale, money, t } from '../i18n/language.mjs';
import { loadAlternative, startAlternative } from '../storage/scenarios.mjs';
import { button, el, field, select } from './controls.mjs';

// A system back gesture can close a modal while its write is in flight.
// Other comparisons may still open, but cannot copy the pending winner.
const pendingCopies = new Set();

function copyControl(action, tripId) {
  action.dataset.alternativeSource = tripId;
  action.disabled = pendingCopies.has(tripId);
  return action;
}

function markPending(tripId, value) {
  if (value) pendingCopies.add(tripId);
  else pendingCopies.delete(tripId);
  for (const action of document.querySelectorAll('button[data-alternative-source]')) {
    if (action.dataset.alternativeSource === tripId) action.disabled = value;
  }
}

const same = (a, b) => a.ref.tripId === b.ref.tripId && a.ref.scenarioId === b.ref.scenarioId;
const sourceLabel = row => (row.ref.scenarioId ? t('Scenario · ') : t('Trip · ')) + row.name;
const value = (amount, currency) => amount == null || !currency ? t('Unknown') : money(amount, currency);
const price = (row, amount) => value(amount, row.currency);
const amountPerDay = row => row.days ? new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 })
  .format(row.stops / row.days) : null;

function estimate(row) {
  if (!row.currency) return t('Currency not set');
  const buffer = t('Buffer · ') + price(row, row.bufferMinor);
  if (row.empty) return row.bufferMinor ? buffer : t('No prices entered');
  if (row.ref.scenarioId) return t('Scenario estimate · ') + price(row, row.knownMinor - row.bufferMinor) + ' · ' + buffer;
  return [t('Net paid · ') + price(row, row.paidMinor), t('Still committed · ') + price(row, row.committedMinor),
    t('Estimates · ') + price(row, row.estimatedMinor), buffer].join(' · ');
}

function compareTable(report, selected, preferences, choose, remove) {
  const { rows, currency } = report;
  const region = el('div', null, 'alternatives-scroll');
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', t('Plan details'));
  const table = el('table');
  table.append(el('caption', t('Side-by-side comparison')));
  const header = table.createTHead().insertRow();
  header.append(el('th', t('Plan')));
  for (const [index, row] of rows.entries()) {
    const heading = el('th');
    heading.scope = 'col';
    heading.append(el('small', (row.ref.scenarioId ? t('Scenario') : t('Trip')) + ' · ' + (index + 1)),
      el('strong', row.name));
    if (row.ref.scenarioId) heading.append(el('small', row.source));
    header.append(heading);
  }
  const body = table.createTBody();
  function line(label, read) {
    const tr = body.insertRow();
    const th = el('th', label);
    th.scope = 'row';
    tr.append(th);
    for (const [i, row] of rows.entries()) tr.insertCell().append(read(row, i) || t('Unknown'));
  }
  line(t('Destination'), row => row.destination);
  line(t('Dates'), row => row.startDate ? calendarDate(row.startDate) + ' – ' + calendarDate(row.endDate) : row.window);
  line(t('Days'), row => row.days ? String(row.days) : '');
  line(t('Group size'), row => String(row.people));
  line(t('Pace'), row => [
    row.pace, row.days && (row.stops === 1 ? t('1 stop · {0} per day', amountPerDay(row))
      : t('{0} stops · {1} per day', row.stops, amountPerDay(row))),
    row.travelMinutes != null && t('{0} min traveling', row.travelMinutes),
  ].filter(Boolean).join(' · '));
  line(t('Total with buffer'), row => {
    const names = row.missingCategories?.map(key => t(categoryLabels[key]))
      ?? row.missingItems.map(item => typeof item === 'string' ? item : t(item.key));
    const detail = names.length ? ' · ' + names.join(', ') + (row.missing > names.length ? '…' : '') : '';
    if (!row.currency) return t('Currency not set') + detail;
    if (row.empty && !row.knownMinor) return t('No prices entered') + detail;
    if (!row.missing) return price(row, row.totalMinor);
    return t('{0} known · {1} missing', price(row, row.knownMinor), row.missing) + detail;
  });
  line(t('Cost per person'), row => price(row, row.averageMinor));
  if (rows.some(row => row.currency && row.currency !== currency)) {
    line(t('Per person in {0}', currency), row => {
      if (row.missingRate) return t('No dated exchange rate');
      const amount = value(row.comparableMinor, currency);
      return row.rate ? amount + ' · ' + t('Rate {0} on {1}', decimalText(row.rate.rate), calendarDate(row.rate.date)) : amount;
    });
  }
  line(t('Price breakdown'), estimate);
  for (const key of selected) {
    line(key === 'pace' ? t('Preferred pace') : t(preferenceLabels[key]), row => {
      if (row.ref.scenarioId) return key === 'pace' ? row.pace : t('Not specified for a scenario');
      try {
        // These fields are free text, even when they match a translated label.
        const text = preferences.getTrip(row.ref.tripId)?.[key];
        return typeof text === 'string' && text.trim() ? text : t('Unknown');
      } catch { return t('Preferences unavailable'); }
    });
  }
  line(t('Trade-offs'), row => [
    row.lowCost && t('Lower cost per person'), row.shorter && t('Fewest days'), row.lighter && t('Fewest stops per day'),
    row.missing && t('Incomplete estimate'), row.missingRate && t('No dated exchange rate'),
  ].filter(Boolean).join(' · ') || t('Review the differences'));
  line(t('Choose a plan'), (row, i) => {
    const actions = el('div');
    const name = rows.filter(item => item.name === row.name).length > 1 ? row.name + ' · ' + (i + 1) : row.name;
    const start = button(t('Start from {0}', name), () => choose(i));
    if (rows.length < 2) start.disabled = true;
    else copyControl(start, row.ref.tripId);
    const discard = button(t('Remove {0}', name), () => remove(i), 'quiet');
    actions.append(start, discard);
    return actions;
  });
  region.append(table);
  return region;
}

function openComparison(trip, { storage, preferences, openTrip, reportCopy }) {
  const dialog = el('dialog', null, 'alternatives');
  dialog.setAttribute('aria-label', t('Compare trips'));
  const picker = el('div', null, 'alternative-picker');
  const notes = el('div');
  const details = el('div');
  const message = el('p');
  message.setAttribute('role', 'status');
  const alert = el('p');
  alert.setAttribute('role', 'alert');
  const confirmation = el('form');
  const comparison = el('div');
  const cancel = button(t('Cancel'), () => dialog.close(), 'quiet');
  const settings = el('fieldset');
  const selected = new Set();
  const choices = [];
  let pending = false, request = 0;
  const fail = text => alert.replaceChildren(el('span', text));
  const clear = () => alert.replaceChildren();
  const source = select(t('Saved trip'), 'saved-trip', []).lastChild;
  // The first response seeds the current trip. Keep Cancel available
  // while it loads, but do not let later choices supersede it.
  source.disabled = settings.disabled = true;
  const option = select(t('Add a saved plan'), 'alternative', []).lastChild;
  const currency = select(t('Comparison currency'), 'comparison-currency', []).lastChild;
  currency.parentElement.hidden = true;
  const available = [];
  const revisions = new Map();
  const add = button(t('Add plan'), () => {
    const row = available[Number(option.value)];
    if (!row || !option.value || choices.length >= maxPlans || choices.some(item => same(item, row))) return;
    choices.push(row);
    draw();
    if (add.disabled) details.querySelector('[role=region]').focus();
  });
  function options() {
    option.replaceChildren();
    const counts = new Map();
    for (const row of available) counts.set(sourceLabel(row), (counts.get(sourceLabel(row)) ?? 0) + 1);
    for (const [i, row] of available.entries()) {
      const label = sourceLabel(row);
      const repeated = counts.get(label) > 1;
      if (!choices.some(item => same(item, row))) option.add(new Option(label + (repeated ? ' · ' + (i + 1) : ''), String(i)));
    }
    add.disabled = option.disabled = !option.length || choices.length >= maxPlans;
    // Only a successful read supplies plans. Keep the pending or failed
    // read's feedback when a preference or currency changes in the meantime.
    if (available.length) {
      if (!option.length) option.add(new Option(t('All available plans added'), ''));
      message.textContent = t('{0} of {1} plans selected', choices.length, maxPlans);
    }
  }
  function draw() {
    options();
    const prior = currency.value;
    const values = new Set(choices.map(row => row.currency).filter(Boolean));
    for (const row of choices) if (row.rate?.currency) values.add(row.rate.currency);
    currency.replaceChildren();
    for (const code of values) currency.add(new Option(code, code));
    if (values.has(prior)) currency.value = prior;
    currency.parentElement.hidden = values.size < 2;
    const report = comparePlans(choices, currency.value);
    notes.replaceChildren();
    if (report.differentParties) notes.append(el('p', t('Group sizes differ. Compare the per-person figures.')));
    if (report.missingRates) notes.append(el('p', t('A dated exchange rate is missing. Prices stay in their original currencies.')));
    if (choices.some(row => row.missing)) notes.append(el('p',
      t('Missing prices, a blank plan or an unknown currency prevent a complete comparison. Known amounts are subtotals.')));
    details.replaceChildren();
    if (choices.length) details.append(compareTable(report, selected, preferences, choose, i => {
      choices.splice(i, 1);
      draw();
      source.focus();
    }));
  }

  async function load(initial = false) {
    const ticket = ++request;
    clear();
    available.length = 0;
    options();
    message.textContent = t('Loading saved plans…');
    try {
      if (initial) {
        const library = await storage.listTrips();
        if (ticket !== request || !dialog.open) return;
        for (const [index, item] of library.entries()) {
          revisions.set(item.tripId, item.revision);
          source.add(new Option((index + 1) + ' · ' + item.title, item.tripId));
        }
        source.value = trip.tripId;
      }
      const id = source.value;
      if (!revisions.has(id)) throw new Error('A saved plan changed or was removed. Reopen the comparison.');
      const { trip: current, list } = await loadAlternative(storage, id, revisions.get(id));
      if (ticket !== request || !dialog.open) return;
      available.push(...planChoices(current, list));
      // Loading another source changes only the picker. Replacing the
      // existing table would discard focus on a plan under review.
      if (!initial) return options();
      choices.push(available[0]);
      draw();
      source.disabled = settings.disabled = false;
    } catch (error) {
      if (ticket !== request || !dialog.open) return;
      message.textContent = '';
      if (error.status === 403) {
        comparison.replaceChildren();
        fail(t('Plan access is no longer available. Reopen My trips.'));
      } else if (error.status === 409 || error.message?.includes('changed')) {
        fail(t('A saved plan changed or was removed. Reopen the comparison.'));
      } else fail(feedback(error.message));
    }
  }

  function choose(winner) {
    const row = choices[winner];
    const id = row.ref.tripId;
    if (pendingCopies.has(id)) return;
    ++request;
    message.textContent = '';
    clear();
    const copyId = crypto.randomUUID();
    const name = field(t('New trip name'), 'copy-title', copyName({ title: row.name }, t), { maxLength: 200, required: true });
    const submit = el('button', t('Create private trip'));
    submit.type = 'submit';
    const back = button(t('Back to comparison'), () => {
      clear();
      confirmation.hidden = true;
      comparison.hidden = false;
      if (available.length) draw();
      else void load();
      source.focus();
    });
    comparison.hidden = true;
    confirmation.hidden = false;
    confirmation.replaceChildren(el('h3', row.name), el('p',
      t('Create a private copy with the planned stops and estimates. Traveler names, addresses, bookings, payments, private settings and guests are excluded. The originals stay unchanged.')),
    name, back, submit);
    name.lastChild.focus();
    confirmation.onsubmit = async event => {
      event.preventDefault();
      if (pending || pendingCopies.has(id) || submit.disabled || confirmation.hidden) return;
      const title = name.lastChild.value.trim();
      clear();
      if (!title || hasContactDetails(title) || hasBookingReference(title)) {
        name.lastChild.focus();
        return fail(!title ? t('Please complete this field.') : t('Remove contact or booking details from the copy name.'));
      }
      markPending(id, true);
      dialog.setAttribute('closedby', 'none');
      pending = submit.disabled = back.disabled = cancel.disabled = true;
      name.lastChild.readOnly = true;
      message.textContent = t('Creating private trip…');
      try {
        const selection = { choices: choices.map(choice => choice.ref), winner, copyId, title };
        const created = await startAlternative(selection, document.documentElement.lang);
        if (!dialog.open) return reportCopy();
        dialog.close();
        await openTrip(created.tripId);
      } catch (error) {
        if (!dialog.open) return reportCopy(() => t('Could not confirm the new trip. Check My trips before trying again.'));
        pending = cancel.disabled = false;
        dialog.removeAttribute('closedby');
        message.textContent = '';
        if (error instanceof TypeError || error.code === 'LOCAL_ABORT') {
          submit.disabled = back.disabled = name.lastChild.readOnly = false;
          fail(feedback(error.message));
        } else if (error.status === 403) {
          confirmation.replaceChildren();
          comparison.replaceChildren();
          fail(t('Plan access is no longer available. Reopen My trips.'));
        } else if (error.status === 409 || error.message?.includes('changed')) {
          fail(t('A saved plan changed or was removed. Reopen the comparison.'));
        } else fail(t('Could not confirm the new trip. Check My trips before trying again.'));
      } finally {
        markPending(id, false);
      }
    };
  }

  picker.append(source.parentElement, option.parentElement, add, currency.parentElement);
  settings.append(el('legend', t('Show saved trip preferences')));
  for (const key of ['pace', 'accessibility', 'interests', 'meals', 'transport', 'accommodation']) {
    const label = field(t(preferenceLabels[key]), key, key, { type: 'checkbox' });
    label.className = 'choice';
    label.lastChild.onchange = () => {
      if (label.lastChild.checked) selected.add(key);
      else selected.delete(key);
      draw();
    };
    settings.append(label);
  }
  source.onchange = () => load();
  currency.onchange = draw;
  comparison.append(el('p', t('Choose two to four saved trips or active scenarios. Scroll across to compare each plan.')),
    picker, settings, notes, details, el('p',
      t('Prices cover the entered items and buffer. Cost per person is a rounded group average, independent of payment splits. Rates apply only to the scenario that recorded them.')));
  confirmation.hidden = true;
  dialog.append(el('h2', t('Compare trips')), comparison, confirmation, message, alert, cancel);
  dialog.onkeydown = event => { if (pending && event.key === 'Escape') event.preventDefault(); };
  dialog.oncancel = event => { if (pending) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  void load(true);
}

export function alternativesButton(trip, context) {
  return copyControl(button(t('Compare trips'), () => {
    if (!pendingCopies.has(trip.tripId)) openComparison(trip, context);
  }), trip.tripId);
}
