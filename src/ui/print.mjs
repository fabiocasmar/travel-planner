import { calendarDate, locale, money, t } from '../i18n/language.mjs';

// Shared clients receive only the sections granted by the server. A print
// selection can narrow that projection, never recover a missing section.
export function itineraryForPrint(trip, selected, options = {}) {
  const days = [];
  const included = new Map();
  for (const day of trip.days) {
    if (!selected.has(day.dayId)) continue;
    const page = {
      number: day.offset + 1, date: day.date,
      visits: day.visits.map(visit => ({
        name: visit.name, time: visit.time, minutes: visit.durationMinutes,
        ...(options.locations && { location: visit.location, zone: visit.timeZone }),
      })),
    };
    days.push(page);
    included.set(day.dayId, { page, visits: day.visits });
  }
  if (options.reservations) {
    for (const booking of trip.reservations ?? []) {
      const day = included.get(booking.dayId);
      const visit = day?.visits.find(item => item.visitId === booking.visitId);
      if (!visit) continue;
      (day.page.reservations ??= []).push({
        name: visit.name, date: booking.date, time: booking.time, zone: booking.timeZone,
        status: booking.status,
      });
    }
  }
  if (options.payments && trip.currency) {
    const totals = new Map();
    for (const item of trip.expenses ?? []) {
      if (included.has(item.dayId)) totals.set(item.dayId, (totals.get(item.dayId) ?? 0) + item.amountMinor);
    }
    for (const [id, amountMinor] of totals) included.get(id).page.paid = { amountMinor, currency: trip.currency };
  }
  return { days, ...(days.length && options.title && { title: trip.title }) };
}

function element(tag, text, style) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
}

function dayLabel(day) {
  return t('Day ') + day.number + (day.date ? ' · ' + calendarDate(day.date) : '');
}

function paperFor({ title, days }) {
  const paper = element('div', '', 'itinerary-paper');
  if (!days.length) return paper;
  const calendarZone = 'UTC';
  const format = new Intl.DateTimeFormat(locale(), {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: calendarZone,
  });
  const pad = number => String(number).padStart(2, '0');
  for (const [index, day] of days.entries()) {
    const sheet = element('div', null, 'paper-day');
    if (index === 0 && title) sheet.append(element('h2', title, 'paper-title'));
    const table = element('table');
    const columns = element('colgroup');
    columns.append(element('col'), element('col'));
    table.append(columns);
    const heading = table.createTHead().insertRow();
    const label = element('th');
    label.colSpan = 2;
    const top = element('div', null, 'paper-label');
    top.append(element('span', t('Day ') + pad(day.number)), element('span', t('Itinerary')));
    label.append(top, element('h3', day.date ? format.format(new Date(day.date)) : t('Date to be decided')));
    heading.append(label);
    const body = table.createTBody();
    for (const [i, item] of day.visits.entries()) {
      const row = body.insertRow();
      const time = row.insertCell();
      time.append(element('strong', item.time || t('Flexible')));
      if (item.minutes) time.append(element('small', item.minutes + t(' min')));
      const content = row.insertCell();
      content.append(element('span', pad(i + 1), 'paper-number'), element('strong', item.name));
      if (item.location) content.append(element('small', item.location));
      if (item.zone) content.append(element('small', item.zone));
    }
    if (!day.visits.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = 2;
      empty.textContent = t('No planned activities');
    }
    for (const booking of day.reservations ?? []) {
      const row = body.insertRow();
      row.className = 'paper-extra';
      row.insertCell().append(element('strong', booking.time), element('small', calendarDate(booking.date)));
      const details = row.insertCell();
      const status = booking.status === 'confirmed' ? t('Confirmed booking') : t('Canceled booking');
      details.append(element('small', status), element('strong', booking.name));
      if (booking.zone) details.append(element('small', booking.zone));
    }
    if (day.paid) {
      const total = body.insertRow().insertCell();
      total.colSpan = 2;
      total.className = 'paper-total';
      const { amountMinor, currency } = day.paid;
      total.append(element('span', t('Payments before refunds')), element('strong', money(amountMinor, currency)));
    }
    sheet.append(table);
    paper.append(sheet);
  }
  return paper;
}

function button(label, click, style = 'quiet') {
  const control = element('button', label, style);
  control.type = 'button';
  control.onclick = click;
  return control;
}

function checkbox(group, label, checked = false) {
  const wrapper = element('label');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  wrapper.append(input, element('span', label));
  group.append(wrapper);
  return input;
}

function group(title) {
  const group = element('fieldset');
  group.append(element('legend', title));
  return group;
}

function styleSheet(target, css) {
  if (!target.CSSStyleSheet?.prototype.replaceSync || !target.document.adoptedStyleSheets) return;
  const sheet = new target.CSSStyleSheet();
  sheet.replaceSync(css);
  target.document.adoptedStyleSheets = [...target.document.adoptedStyleSheets, sheet];
}

function closeOutput(session) {
  if (session.child && !session.child.closed) session.child.close();
  session.child = null;
}

function discardSelection(session) {
  closeOutput(session);
  session.selection = null;
}

// Native modal blocking does not set the inert attribute. Only explicit
// workspace restrictions should retire a preview that is already open.
export function printAvailability(control) {
  if (!control?.isConnected || control.closest('[hidden], [inert], .access-restricted')) return 'unavailable';
  return control.matches(':disabled') ? 'disabled' : 'ready';
}

function preview(trip, current, opener, session) {
  if (session.detach || printAvailability(opener) !== 'ready') return;
  const previous = session.selection;
  // WebKit touch activation does not focus buttons before opening a modal.
  opener.focus({ preventScroll: true });
  const dialog = element('dialog', null, 'itinerary-preview');
  dialog.setAttribute('aria-label', t('Print preview'));
  const intro = element('div', '', 'print-intro');
  intro.append(element('h2', t('Print preview')), element('p',
    t('Review activity names before sharing. Times are shown as entered. Notes, traveler details and booking codes are excluded.')));
  const selection = group(t('Days to print'));
  const items = element('div', null, 'print-days');
  function dayFields(selected) {
    return trip.days.map(day => checkbox(items, dayLabel({ ...day, number: day.offset + 1 }),
      selected ? selected.ids.has(day.dayId) : day === current));
  }
  let days = dayFields(previous);
  const controls = element('div', null, 'print-actions');
  function selectAll(value) {
    for (const input of days) input.checked = value;
    refresh();
  }
  controls.append(button(t('Select all'), () => selectAll(true)), button(t('Clear selection'), () => selectAll(false)));
  selection.append(controls, items);
  const extras = group(t('Optional details'));
  const title = checkbox(extras, t('Trip title'), previous?.options.title);
  const locations = checkbox(extras, t('Addresses and time zones'), previous?.options.locations);
  let reservations, payments;
  function detailFields(selected) {
    if (trip.reservations?.length) {
      reservations ??= checkbox(extras, t('Reservation status and times'), selected?.options.reservations);
    } else {
      reservations?.parentElement.remove();
      reservations = null;
    }
    if (trip.currency && trip.expenses?.length) {
      payments ??= checkbox(extras, t('Payments in trip currency'), selected?.options.payments);
    } else {
      payments?.parentElement.remove();
      payments = null;
    }
  }
  detailFields(previous);
  const settings = element('div', null, 'print-settings');
  settings.append(selection, extras);
  const status = element('p');
  status.setAttribute('role', 'status');
  const error = element('p');
  error.setAttribute('role', 'alert');
  const view = element('div', null, 'print-sheet');
  const footer = element('div', null, 'print-actions print-footer');
  const submit = button(t('Print or save PDF'), print, 'primary');
  const close = button(t('Close preview'), () => dialog.close());
  footer.append(error, close, submit);
  dialog.append(intro, settings, status, view, footer);
  let checked = new Map(), reviewed;
  function refresh(restoring = false) {
    // Background updates must not silently accept browser-restored controls.
    const inputs = [...settings.querySelectorAll('input')];
    checked = new Map(inputs.map(input => [input, restoring && checked.has(input) ? checked.get(input) : input.checked]));
    const ids = new Set(trip.days.filter((day, i) => checked.get(days[i])).map(day => day.dayId));
    const options = {
      title: checked.get(title), locations: checked.get(locations),
      reservations: checked.get(reservations), payments: checked.get(payments),
    };
    const next = itineraryForPrint(trip, ids, options);
    // Compare only the chosen content, in its original units and language.
    const changed = restoring && JSON.stringify(next) !== JSON.stringify(session.selection.reviewed);
    session.selection = { ids, options, reviewed: next };
    if (restoring && reviewed && !changed) return;
    reviewed = next;
    if (!restoring || changed) closeOutput(session);
    error.textContent = changed ? t('The selected itinerary changed. Review it before printing.') : '';
    submit.disabled = !reviewed.days.length;
    const count = submit.disabled ? t('Choose at least one day.') : t('Selected days · {0}', reviewed.days.length);
    if (status.textContent !== count) status.textContent = count;
    view.replaceChildren(paperFor(reviewed));
  }
  function update(next) {
    if (!dialog.open || !dialog.isConnected) return retire();
    const focused = document.activeElement;
    const index = days.indexOf(focused);
    const dayId = trip.days[index]?.dayId;
    const top = dialog.scrollTop, listTop = items.scrollTop;
    const before = trip.days;
    trip = next;
    if (before.length !== trip.days.length || before.some((day, i) => day.dayId !== trip.days[i].dayId)) {
      items.replaceChildren();
      days = dayFields(session.selection);
    } else {
      trip.days.forEach((day, i) => {
        if (day.date !== before[i].date || day.offset !== before[i].offset) {
          days[i].nextElementSibling.textContent = dayLabel({ ...day, number: day.offset + 1 });
        }
      });
    }
    detailFields(session.selection);
    refresh(true);
    if (!focused.isConnected || (focused === submit && submit.disabled)) {
      // Match a moved day by identity before falling back to its former position.
      const moved = trip.days.findIndex(day => day.dayId === dayId);
      const replacement = days[moved] ?? days[Math.min(index, days.length - 1)];
      (replacement ?? title).focus({ preventScroll: true });
    }
    items.scrollTop = listTop;
    dialog.scrollTop = top;
  }
  function available() {
    return dialog.open && dialog.isConnected && printAvailability(opener) === 'ready';
  }
  function print() {
    if (session.submit !== submit) return;
    // A click can precede the observer callback in the same turn.
    if (!available()) return retire();
    // Some browsers restore form values without dispatching change.
    if ([...checked].some(([field, value]) => field.checked !== value)) {
      refresh();
      error.textContent = t('Selections changed. Review this preview before printing.');
      return;
    }
    closeOutput(session);
    error.textContent = '';
    try {
      // Isolate both the printable DOM and the browser's automatic headers.
      // No application URL, private page title or persisted document.
      const beforePrint = document.activeElement;
      const output = session.child = window.open('about:blank', '_blank');
      if (!output) throw new Error();
      output.opener = null;
      output.document.title = t('Itinerary');
      output.document.documentElement.lang = document.documentElement.lang;
      styleSheet(output, paperStyle + printStyle);
      output.document.body.replaceChildren(paperFor(reviewed));
      output.addEventListener('afterprint', () => {
        output.close();
        if (session.child === output) {
          session.child = null;
          if (document.activeElement === beforePrint || document.activeElement === document.body) {
            session.submit?.focus();
          }
        }
      }, { once: true });
      output.focus();
      output.print();
    } catch {
      closeOutput(session);
      error.textContent = t('Allow a new window to print, then try again.');
    }
  }
  function detach() {
    observer.disconnect();
    window.removeEventListener('pagehide', retire);
    dialog.removeEventListener('close', retire);
    // A render can intervene between dismissal and the queued close event.
    if (!dialog.open) discardSelection(session);
    dialog.remove();
    session.detach = session.update = session.submit = null;
  }
  function retire() {
    if (dialog.open) dialog.close();
    detach();
  }
  // Shared access checks detach explicitly before rebuilding the page.
  // Other changes that hide or remove the opener end either preview.
  const observer = new MutationObserver(() => {
    if (!available()) retire();
  });
  session.detach = detach;
  session.update = update;
  session.submit = submit;
  dialog.addEventListener('change', () => refresh());
  dialog.addEventListener('close', retire, { once: true });
  window.addEventListener('pagehide', retire);
  document.body.append(dialog);
  refresh(Boolean(previous));
  dialog.showModal();
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributeFilter: ['class', 'hidden', 'inert', 'disabled'],
  });
}

let styled = false;
export function printButton(trip, current = trip.days[0], session = {}) {
  if (!styled) {
    styleSheet(window, paperStyle + previewStyle);
    styled = true;
  }
  session.trip = trip;
  session.current = current;
  const open = button(t('Print itinerary'), () => preview(session.trip, session.current, open, session));
  open.id = 'print-itinerary';
  open.disabled = !trip.days.length;
  return open;
}

export function createSharedPrinter() {
  let session, generation = 0;
  function endSession() {
    if (!session) return;
    session.detach?.();
    discardSelection(session);
    session = null;
  }
  return ({ phase, trip, role, scope, refreshing, pending, showSavedDay } = {}) => {
    // Multiple states can arrive before the page attaches its controls.
    // Invalidate older restores even when a loading render reuses the DOM.
    const currentRender = ++generation;
    const previousButton = session?.button;
    const fullPlan = trip && !trip.offlineDay && !showSavedDay && !pending;
    const ready = fullPlan && phase === 'confirmed' && !refreshing;
    const permissions = ready && [Array.isArray(trip.expenses), Array.isArray(trip.reservations)].join('/');
    if (session && (!trip || session.tripId !== trip.tripId || session.scope !== scope || session.role !== role
        || (ready && session.permissions !== permissions))) endSession();
    if (!ready) {
      if (previousButton) previousButton.disabled = true;
      document.body.dataset.printHint = t('Printing is unavailable until trip access is confirmed.');
      // A brief access check on return from the print tab can resume.
      // Offline and pending views let people start other work instead.
      if (phase === 'loading' && fullPlan) session?.detach?.();
      else endSession();
      return;
    }
    session ??= { tripId: trip.tripId, scope, role, permissions };
    const translating = session.language !== locale();
    if (!session.button || translating) {
      session.detach?.();
      session.language = locale();
      session.button = printButton(trip, trip.days[0], session);
    } else if (session.revision !== trip.revision) {
      session.update?.(trip);
    }
    session.revision = trip.revision;
    session.trip = trip;
    session.current = trip.days[0];
    if (previousButton && previousButton !== session.button) previousButton.disabled = true;
    session.button.disabled = !trip.days.length;
    document.body.dataset.printHint = session.button.disabled ? t('Printing requires at least one trip day.')
      : t('Use Print itinerary to choose what to include.');
    if (session.selection && !session.detach) {
      const current = session;
      queueMicrotask(() => {
        if (currentRender !== generation || session !== current || current.detach || !current.selection) return;
        // The host temporarily focuses a status or heading while checking
        // access. Respect a deliberate move to a different control.
        const focused = document.activeElement;
        const resume = !focused || focused === document.body || focused === current.button
          || focused.matches('#status, #shared-title, #draft-heading') || (translating && focused.id === 'language');
        if (!resume || printAvailability(current.button) !== 'ready') return discardSelection(current);
        preview(trip, trip.days[0], current.button, current);
      });
    }
    return session.button;
  };
}

// The preview and print window share one static stylesheet. A constructed
// sheet works from disk without inline styles, remote fonts or a CSS fetch.
const paperStyle = `
.itinerary-paper {
  color: #143b36; font: 11pt/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere; text-align: left;
}
.itinerary-paper * { box-sizing: border-box; }
.paper-day { background: white; }
.paper-title {
  font: 400 23pt/1.13 Georgia, serif; letter-spacing: -.025em; margin: 0 0 18pt;
  break-inside: avoid; break-after: avoid;
}
.itinerary-paper table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.itinerary-paper col:first-child { width: 23%; }
.itinerary-paper thead { display: table-header-group; break-inside: avoid; break-after: avoid; }
.itinerary-paper tr { break-inside: avoid; }
.itinerary-paper th { text-align: left; padding: 0 0 10pt; border-bottom: 1.6pt solid #175749; }
.paper-label {
  display: flex; justify-content: space-between; gap: .6em; flex-wrap: wrap;
  color: #14614f; font-size: 9pt; letter-spacing: .105em; text-transform: uppercase; font-weight: 720;
}
.itinerary-paper h3 { font: 400 20pt/1.15 Georgia, serif; letter-spacing: -.02em; margin: 5pt 0 0; }
.itinerary-paper td { padding: 10pt 0; vertical-align: top; border-bottom: .7pt solid #bdd0c9; }
.itinerary-paper td:first-child:not([colspan]) { width: 23%; padding-right: 8pt; }
.itinerary-paper td:first-child strong { color: #125548; }
.itinerary-paper strong { font-size: 11.5pt; font-weight: 650; }
.itinerary-paper small { display: block; margin-top: 2pt; color: #425c58; font-size: 10pt; }
.paper-number { color: #8b481b; margin-right: 9pt; font-weight: 600; font-size: 9.5pt; }
.paper-extra td, .itinerary-paper .paper-total { border-top: 1.4pt solid #50816e; }
.itinerary-paper .paper-total strong { display: block; font-size: 14pt; }
`;

const printStyle = `
@page {
  margin: 16mm 16mm 19mm;
  @bottom-left { content: "Travel Planner"; font: 9pt sans-serif; color: #44605a; }
  @bottom-right { content: counter(page) " / " counter(pages); font: 9pt sans-serif; color: #44605a; }
}
body { margin: 0; background: white; }
.paper-day + .paper-day { break-before: page; }
@media screen { .paper-day { max-width: 680px; margin: 0 auto; padding: 24px; } }
`;

const previewStyle = `
dialog.itinerary-preview {
  box-sizing: border-box; margin: auto; width: min(940px, 96vw); max-width: 96vw;
  max-height: 94vh; max-height: 94dvh; overflow: auto; overscroll-behavior: contain;
  padding: clamp(12px, 3vw, 26px); padding-bottom: 0; border: 1px solid #b9cdc5;
  border-radius: 18px; background: #f4f6f1; color: #143b36; overflow-wrap: anywhere;
}
dialog.itinerary-preview::backdrop { background: #102e2980; }
.itinerary-preview .print-intro h2 { margin: 0; font: 400 1.8rem/1.2 Georgia, serif; }
.itinerary-preview p { font-size: .96rem; line-height: 1.45; color: #405c54; margin: 10px 0; }
.itinerary-preview .print-settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 12px; }
.itinerary-preview fieldset {
  border: 1px solid #b9cdc5; background: white; border-radius: 12px; min-width: 0; padding: 4px 12px 10px; margin: 0;
}
.itinerary-preview legend { color: #165448; font-size: 1rem; font-weight: 650; padding-inline: 5px; }
.itinerary-preview label {
  display: flex; align-items: center; gap: 10px; font: 500 .95rem/1.3 system-ui, sans-serif;
  min-height: 44px; margin: 0; cursor: pointer;
}
.itinerary-preview input[type=checkbox] {
  margin: 0; width: 20px; min-width: 20px; height: 20px; min-height: 20px; padding: 0; accent-color: #165548;
}
.itinerary-preview .print-days { max-height: 11rem; overflow-y: auto; padding: 3px 5px; }
.itinerary-preview .print-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.itinerary-preview button { margin: 0; padding: 9px 12px; font-size: .9rem; min-height: 44px; }
.itinerary-preview button.quiet { background: #e6efea; color: #134d40; border: 1px solid #b5ccc3; }
.itinerary-preview .paper-day { border: 1px solid #cdd9d4; padding: clamp(12px, 4vw, 36px); margin: 0 auto 16px; max-width: 728px; }
.itinerary-preview .print-footer {
  position: sticky; bottom: 0; justify-content: flex-end; padding-block: 12px;
  background: #f4f6f1; border-top: 1px solid #bdd0c9;
}
.itinerary-preview [role=alert] { flex-basis: 100%; margin: 0; color: #912c13; }
.itinerary-preview [role=alert]:empty { display: none; }
@media (max-width: 540px) {
  .itinerary-preview .paper-title { font-size: 17pt; }
  .itinerary-preview h3 { font-size: 16pt; }
  .itinerary-preview col:first-child, .itinerary-preview td:first-child:not([colspan]) { width: 34%; }
  .itinerary-preview .print-footer button { flex: 1 1 108px; }
}
`;
