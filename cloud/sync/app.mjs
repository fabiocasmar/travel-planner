import { calendarDate, decimalInput, decimalText, feedback, money, t, watchValues } from './i18n/language.mjs';
import { createSharedPrinter } from './ui/print.mjs';
import { todayCard } from './ui/today.mjs';
import { baseOf, createSyncClient } from './client.mjs';
import { parseAmount, sharedPayment } from './money.mjs';
import { renderSchedule, scheduleDraft, travelDetails } from './itinerary.mjs';
import { expenseDraft, paymentDetails, refreshAmounts, renderExpense, spendingSummary } from './payments.mjs';

const byId = name => document.getElementById(name);
const panel = byId('draft');
const refreshValues = watchValues(panel);
const signOut = byId('sign-out');
const sharedPrinter = createSharedPrinter();
let state, draft, client;

export function refreshLanguage() {
  if (!state) return sharedPrinter();
  if (draft?.type === 'expense' || draft?.type === 'settlement') refreshAmounts(draft);
  // Extension labels update in place. Only the sync client should decide
  // whether suspended owner panels can resume after an access check.
  render();
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, click, name) {
  const button = el('button', label);
  if (name) button.setAttribute('aria-label', name);
  // WebKit may activate a button without focusing it. Establish focus at
  // activation so a later body focus means the guest has moved on.
  button.onclick = event => {
    if (panel.contains(button)) button.focus({ preventScroll: true });
    return click(event);
  };
  return button;
}

// A changing language or revision can change the wording and order of
// actions. Identify each action by purpose, independent of its label.
function command(key, label, click) {
  return Object.assign(action(label, click), { id: 'shared-' + key });
}

function input(label, key, type = 'text', options) {
  const field = el('label', label);
  const control = el(type === 'select' ? 'select' : 'input');
  if (options) {
    for (const [value, text] of options) control.add(new Option(text, value));
  } else control.type = type;
  control.name = key;
  control.value = draft[key] ?? '';
  control.oninput = () => { draft[key] = control.value; };
  field.append(control);
  panel.append(field);
  return control;
}

function amount(minor) {
  const { currency } = state.trip;
  if (!currency || minor == null) return t('Unknown');
  return money(minor, currency);
}

function hideDraft() {
  panel.hidden = true;
  panel.removeAttribute('aria-labelledby');
  panel.replaceChildren();
}

function clearDraft() {
  draft = undefined;
  hideDraft();
}

// The plan is rebuilt when a draft opens or a watch delivers a new
// revision. Match actions by record identity even after a rename or move.
const openers = new Map();
const keyFor = fields => fields.type + ':' + (fields.type === 'settlement'
  ? fields.entry.fromId + ':' + fields.entry.toId
  : fields.visitId ?? fields.dayId ?? fields.settlementId ?? '');
function trigger(label, fields, name) {
  const button = action(label, () => begin(fields), name);
  openers.set(keyFor(fields), button);
  return button;
}

function returnToPlan(previous) {
  const target = openers.get(keyFor(previous)) ?? byId('summary').querySelector('h1') ?? byId('status');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'center' });
}

function cancelDraft() {
  const previous = draft;
  clearDraft();
  render();
  returnToPlan(previous);
}

panel.onkeydown = event => {
  // The offline notice offers explicit discard only. There are no visible
  // edits for the user to inspect before pressing Escape.
  if (event.key === 'Escape' && draft && byId('draft-heading') && !state.pending && !draft.loading) {
    event.preventDefault();
    cancelDraft();
  }
};

function begin(fields) {
  if (state.pending || state.role === 'viewer' || draft) return;
  draft = { ...fields, base: baseOf(state.trip) };
  if (state.trip.offlineDay) draft.savedDayId = state.trip.days[0].dayId;
  render();
  const field = panel.querySelector('input,select');
  if (field && fields.type !== 'delay') field.focus();
  else focusDraft();
}

// File proposals specify an absolute slot. Manual choices instead refer
// to the stop that should follow the moved visit, or to the current end.
function moveSlot() {
  const destination = state.trip.days.find(day => day.dayId === draft.dayId);
  const others = destination?.visits.filter(visit => visit.visitId !== draft.visitId) ?? [];
  const completed = new Set(state.trip.visitFacts.map(fact => fact.visitId));
  let index = draft.index;
  if (draft.manual) {
    const anchor = draft.beforeVisitId;
    if (!destination || completed.has(anchor)) index = -1;
    else index = anchor == null ? others.length : others.findIndex(visit => visit.visitId === anchor);
  }
  return { destination, others, completed, index };
}

function boundMove() {
  const { revision, currentVersionId, ...revisions } = draft.base;
  const { visitId, dayId } = draft;
  const { index } = moveSlot();
  if (index < 0) return null;
  return {
    schemaVersion: 1, tripId: state.trip.tripId, parentVersionId: currentVersionId, ...revisions,
    idempotencyKey: crypto.randomUUID(),
    operations: [{ type: 'moveVisit', visitId, dayId, ...(index !== undefined && { index }) }],
  };
}

// A reply can resize the draft above the itinerary or rebuild the plan.
// Keep a visible reading position by record identity, without moving focus.
const readingTargets = new Map();
function readingTarget(id, node) {
  readingTargets.set(id, node);
  return node;
}

function readingPosition() {
  const id = draft?.reading;
  if (!id || document.activeElement !== document.body) return;
  const before = readingTargets.get(id)?.getBoundingClientRect();
  if (!before || before.bottom <= 0 || before.top >= innerHeight) return;
  return () => {
    const after = readingTargets.get(id)?.getBoundingClientRect();
    if (after && document.activeElement === document.body) window.scrollBy(0, after.top - before.top);
  };
}

function refreshReview() {
  const here = panel.contains(document.activeElement);
  const resume = readingPosition();
  renderDraft();
  if (here) focusDraft();
  else resume?.();
}

async function preview(proposal = boundMove()) {
  if (!proposal) return render();
  const current = draft;
  current.loading = true;
  current.error = '';
  refreshReview();
  try {
    const result = await client.preview(proposal);
    if (draft !== current) return;
    if (result.replayed) reportDraftError(current, 'Already applied. Close this draft.');
    else current.preview = result;
  } catch {
    reportDraftError(current, 'Cannot review this version. Check the latest trip and recompute.');
    current.conflict = true;
  } finally {
    if (draft === current) {
      current.loading = false;
      refreshReview();
    }
  }
}

function comparison(preview) {
  for (const { offset, before, after } of preview.days) {
    const order = route => route.visits.map(v => v.name).join(' → ') || t('Open day');
    panel.append(el('h2', t('Day ') + (offset + 1)), el('p', order(before) + ' → ' + order(after)));
  }
  if (preview.forecast) {
    const { incomplete, knownDeltaMinor } = preview.forecast;
    panel.append(el('p', (incomplete ? t('Incomplete prices · known change ') : t('Forecast change · ')) + amount(knownDeltaMinor)));
  }
  for (const text of [...preview.blockers, ...preview.warnings]) panel.append(el('small', feedback(text)));
}

function focusDraft() {
  const heading = panel.querySelector('h2');
  if (!heading) return;
  heading.focus();
  panel.scrollIntoView({ block: 'start' });
}

async function compareDelay() {
  const current = draft;
  const { dayId, baseTime, delayMinutes } = current;
  current.base = baseOf(state.trip);
  current.query = { dayId, baseTime, delayMinutes: delayMinutes === '' ? null : Number(delayMinutes) };
  current.loading = true;
  current.error = '';
  current.conflict = false;
  current.report = current.selected = null;
  refreshReview();
  try {
    current.report = await client.delay(current.base, current.query);
  } catch (error) {
    current.conflict = error.status === 409;
    reportDraftError(current, error.protectedDetails ? 'This change affects protected details. Ask the owner to review it.'
      : current.conflict ? 'The plan changed. Check the latest day before comparing again.'
      : 'Cannot compare. Check the connection, upcoming departure, delay and saved route settings.');
  } finally {
    if (draft === current) {
      current.loading = false;
      refreshReview();
    }
  }
}

function renderDelay(stale, waiting) {
  const { report, selected, query, base } = draft;
  const minutes = value => value == null ? t('Unknown') : value + t(' min');
  function route(title, option) {
    const { slackMinutes } = option;
    const margin = slackMinutes == null ? t('Unknown margin') : slackMinutes < 0 ? minutes(-slackMinutes) + t(' late')
      : slackMinutes === 0 ? t('Tight fit') : minutes(slackMinutes) + t(' left');
    const row = el('article');
    row.append(el('h3', title), el('p', option.stops.join(' → ')),
      el('strong', minutes(option.durationMinutes) + ' · ' + margin),
      el('small', [minutes(option.walkingMinutes) + t(' walking'), minutes(option.travelMinutes) + t(' total travel'),
        minutes(option.visitMinutes) + t(' visiting'), minutes(option.waitMinutes) + t(' wait'),
        minutes(option.restMinutes) + t(' rest')].join(' · ')));
    if (option.latestStart) row.append(el('small', t('Latest start · ') + option.latestStart));
    for (const warning of option.warnings) row.append(el('small', feedback(warning)));
    panel.append(row);
    return row;
  }
  const cancel = command('cancel', report ? t('Decline') : t('Cancel draft'), cancelDraft);
  const controls = el('div', null, 'line');
  if (waiting) {
    const status = el('p', draft.loading ? t('Comparing routes…') : t('Waiting for confirmation…'));
    status.role = 'status';
    panel.append(status);
  }
  if (!report) {
    panel.append(el('p', t('Use the saved starting location. Enter the local departure time or add a delay to it.')));
    input(t('Local time · ') + draft.zone, 'baseTime', 'time');
    Object.assign(input(t('Delay (min)'), 'delayMinutes', 'number'), { min: 0, max: 1439 });
    if (!stale) controls.append(command('compare-delay', t('Compare options'), compareDelay));
  } else {
    const { startTime, zone, target, targetTime, targetZone, dueBy, availableMinutes, bufferMinutes } = report;
    if (selected) panel.append(el('h3', t('Review shared changes')));
    panel.append(el('p', t('Start at ') + startTime + ' ' + zone + ' · ' + minutes(availableMinutes) + t(' available')),
      el('p', target + t(' starts at ') + targetTime + ' ' + targetZone + t('. Arrive by ') + dueBy + ' ' + zone
        + ' · ' + minutes(bufferMinutes) + t(' entry buffer.')));
    route(t('Original route'), report.original);
    for (const option of selected ? [selected] : report.options) {
      const title = option.kind === 'walk' ? t('Walk less') : t('Keep one more stop');
      const row = route(title, option);
      const prefix = option.incomplete ? t('Incomplete prices · known change ') : t('Forecast change · ');
      if ('knownDeltaMinor' in option) row.append(el('p', prefix + amount(option.knownDeltaMinor)));
      if (option.pending.length) row.append(el('p', t('Pending · ') + option.pending.join(', ')));
      if (!option.candidateId) row.append(el('small', t('This route cannot be verified.')));
      else if (!selected) row.append(command('review-' + option.kind, t('Review ') + title, () => {
        draft.selected = option;
        renderDraft();
        focusDraft();
      }));
    }
    if (selected) {
      panel.append(el('p', t('Approval updates the shared itinerary. Skipped stops stay pending. Reservations stay unchanged.')));
      const submit = command('approve-delay', t('Approve changes'), () => {
        void client.apply({ type: 'approveDelay', candidateId: selected.candidateId, query }, base);
      });
      submit.className = 'primary';
      controls.append(submit);
    }
    controls.append(command('timing', selected ? t('Back to options') : t('Change timing'), () => {
      if (selected) draft.selected = null;
      else draft.report = null;
      renderDraft();
      focusDraft();
    }));
  }
  panel.append(controls);
  if (draft.error) showDraftError();
  const offline = state.phase === 'offline';
  if (stale || waiting || offline) {
    for (const control of panel.querySelectorAll('button,input')) control.disabled = true;
  }
  if (stale) {
    panel.append(el('p', t('Review the latest plan and departure time before approving.'), 'notice'));
    if (!waiting && !offline) controls.append(command('recompute-delay', t('Recompute options'), compareDelay));
  }
  if (!waiting) controls.append(cancel);
}

const moveErrorId = destination => destination ? 'move-position-error' : 'move-day-error';

function moveFields(stale) {
  const days = state.trip.days.filter(day => day.scheduleEditable !== false);
  const picker = input(t('Move to day'), 'dayId', 'select',
    days.map(day => [day.dayId, t('Day ') + (day.offset + 1)]));
  const position = input(t('Position'), 'index', 'select', []);
  function populate() {
    const { destination, others, completed, index } = moveSlot();
    position.replaceChildren();
    if (index < 0) {
      const control = destination ? position : picker;
      const prompt = destination ? t('Choose a position') : t('Choose a day from this trip.');
      control.add(Object.assign(new Option(prompt, ''), { disabled: true }), 0);
      control.value = '';
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', moveErrorId(destination));
      if (!destination) {
        position.disabled = true;
        return;
      }
    }
    for (const [slot, visit] of others.entries()) {
      if (!completed.has(visit.visitId)) position.add(new Option(t('Before ') + visit.name, slot));
    }
    position.add(new Option(t('Last'), others.length));
    position.value = index < 0 ? '' : String(index);
  }
  function selectAnchor(visitId, dayChanged = false) {
    draft.beforeVisitId = visitId;
    if (stale) {
      // A changed choice needs a new preview. Recompute availability and
      // keep keyboard focus on the field that initiated the change.
      draft.preview = null;
      draft.error = '';
      render();
    } else if (dayChanged) populate();
  }
  picker.oninput = () => {
    draft.dayId = picker.value;
    selectAnchor(null, true);
  };
  position.oninput = () => {
    if (position.value === '') return;
    selectAnchor(moveSlot().others[Number(position.value)]?.visitId ?? null);
  };
  populate();
}

// Exact shares are created dynamically. Clear their accessible error
// state just like any other field, including when the split is changed.
panel.addEventListener('input', ({ target }) => {
  if (!draft?.invalidField && !draft?.splitError) return;
  const changedSplit = target.name === 'split' && draft.invalidField.startsWith('exact-');
  const changedGroup = draft.splitError && /^(?:equal-|exact-|amount$|split$|benefits-|payerId$|reimburse$)/.test(target.name);
  if (draft.invalidField !== target.name && !changedSplit && !changedGroup) return;
  draft.invalidField = draft.error = '';
  draft.splitError = false;
  for (const control of panel.querySelectorAll('[aria-describedby="draft-error"]')) {
    control.removeAttribute('aria-invalid');
    control.removeAttribute('aria-describedby');
  }
  byId('draft-error')?.remove();
});

// Only a new error gets a live announcement. Background renders retain
// the visible text and field relation. Rejected writes use focus instead.
function reportDraftError(current, message, announce = true) {
  current.error = message;
  current.announceError = announce;
}

function showDraftError() {
  const notice = el('p', feedback(draft.error), 'notice');
  notice.id = 'draft-error';
  if (draft.announceError) notice.role = 'alert';
  draft.announceError = false;
  notice.tabIndex = -1;
  panel.append(notice);
  const invalid = [...panel.querySelectorAll('input,select')].find(control => control.name === draft.invalidField);
  if (invalid) {
    invalid.setAttribute('aria-invalid', 'true');
    invalid.setAttribute('aria-describedby', notice.id);
  }
}

function renderDraft() {
  queueMicrotask(refreshValues);
  if (!draft) return clearDraft();
  if (state.refreshing && !state.showSavedDay) return hideDraft();
  const { type, visitId, dayId, base } = draft;
  // The resumed read may already contain this tab's unacknowledged write.
  // Only the replay receipt can settle that edit or establish a conflict.
  const stale = draft.conflict || (!state.pending && base.revision !== state.trip.revision);
  const waiting = Boolean(state.pending || draft.loading);
  const latest = state.trip.days.flatMap(d => d.visits).find(v => v.visitId === visitId);
  if (state.showSavedDay && (draft.savedDayId !== state.trip.days[0].dayId || type !== 'complete' || !latest)) {
    if (waiting) return hideDraft();
    panel.hidden = false;
    panel.removeAttribute('aria-labelledby');
    const notice = el('p', t('An unsaved draft is waiting for reconnection. Discard it to complete a visit offline.'));
    notice.id = 'hidden-draft';
    notice.tabIndex = -1;
    panel.replaceChildren(notice, command('discard-hidden', t('Discard hidden draft'), cancelDraft));
    return;
  }
  panel.hidden = false;
  const heading = el('h2', state.showSavedDay ? t('Complete ') + latest.name : draft.title());
  heading.id = 'draft-heading';
  heading.tabIndex = -1;
  panel.setAttribute('aria-labelledby', heading.id);
  panel.replaceChildren(heading);
  if (type === 'delay') return renderDelay(stale, waiting);
  if (type === 'reschedule') {
    const current = draft;
    return renderSchedule(panel, {
      state, draft, client, el, command, input, stale, waiting, reportDraftError, showDraftError,
      refresh() {
        if (draft === current) refreshReview();
      },
      cancel: cancelDraft,
      rebase() {
        draft.base = baseOf(state.trip);
        draft.conflict = false;
        draft.error = '';
        render();
        focusDraft();
      },
    });
  }
  if (type === 'expense') {
    const current = draft;
    if (!state.trip.travelers) return clearDraft();
    return renderExpense(panel, {
      state, draft, client, input, stale, waiting, sharedPayment, parseAmount, showDraftError,
      refresh(reply = false) {
        if (draft !== current) return;
        if (draft.error) draft.announceError = true;
        if (reply && !panel.contains(document.activeElement)) return refreshReview();
        renderDraft();
        const invalid = panel.querySelector('[aria-invalid=true]');
        if (invalid) invalid.focus();
        else focusDraft();
      },
      cancel: cancelDraft,
      restart() {
        const day = state.trip.days.find(item => item.dayId === dayId);
        const { description, amount, invalidSeparator } = current;
        const fresh = expenseDraft(state, dayId, day.offset + 1);
        const sameCurrency = fresh.currency === current.currency;
        // Participant IDs may be reused by position. Compare the entire
        // ordered roster, including labels. A blank label could be a
        // hidden contact changed by another session.
        const unchanged = sameCurrency && current.travelerVersion === fresh.travelerVersion
          && current.roster.length === fresh.roster.length
          && current.roster.every(({ id, name }, i) => id === fresh.roster[i].id && name === fresh.roster[i].name
            && (name || current.base.revision === state.trip.revision));
        // Even a fresh linked default must not replace an explicit payer.
        const keep = unchanged ? {
          payerId: current.payerId, split: current.split, equal: current.equal, exact: current.exact,
          invalidShares: current.invalidShares, benefits: current.benefits, reimburse: current.reimburse,
        } : { payerId: '' };
        draft = { ...fresh, ...keep, base: baseOf(state.trip), description,
          ...(sameCurrency && { amount, invalidSeparator }) };
        renderDraft();
        focusDraft();
      },
    });
  }
  const { destination, index } = type === 'move' ? moveSlot() : {};
  const lockedMove = type === 'move' && (destination?.scheduleEditable === false
    || state.trip.days.some(day => day.scheduleEditable === false && day.visits.some(visit => visit.visitId === visitId)));
  if (lockedMove && !waiting) {
    panel.append(el('p', t('Schedule changes are unavailable on this day.'), 'notice'),
      command('cancel', t('Cancel draft'), cancelDraft));
    return;
  }
  const position = destination?.visits.findIndex(visit => visit.visitId === visitId) ?? -1;
  const delivered = position >= 0 && (index === undefined || position === index);
  // moveVisit removes the source before inserting at the requested index.
  const unavailable = index !== undefined &&
    (!destination || index < 0 || index > destination.visits.length - (position >= 0 ? 1 : 0));
  let save, label;
  switch (type) {
    case 'edit':
    case 'add':
      input(t('Activity name'), 'name');
      label = t('Save activity');
      save = () => {
        const name = draft.name?.trim();
        if (!name) throw new Error('Enter an activity name.');
        return type === 'edit' ? { type, visitId, changes: { name } } : { type, dayId, visit: { name } };
      };
      break;
    case 'move':
      if (draft.manual && (!draft.preview || stale)) moveFields(stale);
      if (index !== undefined && destination && (!draft.manual || (draft.preview && !stale))) {
        panel.append(el('p', t('Day ') + (destination.offset + 1) + t(' · Position ') + (index + 1)));
      }
      if (draft.preview) {
        if (!draft.manual || !stale) comparison(draft.preview);
        label = t('Approve move');
        save = () => ({ type: 'approve', preview: draft.preview });
      } else label = t('Review move');
      break;
    case 'complete':
      input(t('Actual date'), 'actualDate', 'date');
      label = t('Confirm visit');
      save = () => {
        const { actualDate } = draft;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(actualDate) || !Number.isFinite(Date.parse(actualDate))
            || new Date(actualDate).toISOString().slice(0, 10) !== actualDate) {
          throw new Error('Choose a valid completion date.');
        }
        return { type, visitId, actualDate };
      };
      break;
    case 'settlement':
    case 'reverseSettlement': {
      if (state.role !== 'owner') return clearDraft();
      const reverse = type === 'reverseSettlement';
      panel.append(el('p', draft.line()));
      if (!reverse) {
        const amount = input(t('Settlement amount'), 'amount');
        amount.inputMode = 'decimal';
        amount.addEventListener('input', () => {
          draft.invalidSeparator = amount.value.includes(decimalText('.') === ',' ? '.' : ',');
        });
      }
      panel.append(el('small', reverse
        ? t('This restores the balance. No money will be sent. Trip spending stays unchanged.')
        : t('Record only repayments already made. No money will be sent. Trip spending stays unchanged.')));
      label = reverse ? t('Confirm reversal') : t('Confirm settlement');
      save = () => {
        const { settlementId, entry } = draft;
        if (reverse) return { type, settlementId };
        const { currency } = state.trip;
        if (draft.invalidSeparator) throw new TypeError('Check the settlement amount and currency.');
        const amountMinor = parseAmount(decimalInput(draft.amount), currency);
        if (!amountMinor || amountMinor > entry.amountMinor) {
          throw new TypeError('Enter a positive amount within the outstanding balance.');
        }
        return { type, settlement: { ...entry, settlementId, currency, amountMinor } };
      };
      break;
    }
    case 'undo':
      panel.append(el('p', t('Restore the earlier route and keep later visit records and payments.')));
      panel.append(el('small', t('Visits to keep · ') + state.trip.visitFacts.length
        + (state.trip.expenses ? t(' · Payments to keep · ') + state.trip.expenses.length : '')));
      label = t('Confirm undo');
      save = () => ({ type });
      break;
  }
  if (draft.error && !unavailable && !(stale && delivered)) showDraftError();
  if (unavailable && draft.manual) {
    const notice = el('p', destination
      ? t('The chosen position is unavailable. Choose another position before reviewing.')
      : t('The chosen day is no longer in this trip. Choose another day.'), 'notice');
    notice.id = moveErrorId(destination);
    panel.append(notice);
  } else if (unavailable) {
    panel.append(el('p', t('Position ') + (index + 1) + t(' is no longer available. Cancel this draft and review a revised proposal.'), 'notice'));
  }
  if (stale) {
    const message = latest ? t(' Latest name · ') + latest.name : '';
    panel.append(el('p', t('The shared plan changed. Your draft has been kept.') + message, 'notice'));
    const done = state.trip.visitFacts.some(fact => fact.visitId === visitId);
    if (type === 'settlement' || type === 'reverseSettlement') {
      panel.append(el('small', t('Cancel this draft and review the latest balances.')));
    } else if (type === 'undo') {
      const { trip } = state;
      // A later route can have its own undo, even one of the same kind.
      if (base.currentVersionId !== trip.currentVersionId || base.routeRevision !== trip.routeRevision
          || draft.undoKind !== trip.undo) {
        panel.append(el('small', t('A newer route replaced this change. Cancel the draft to review the latest route.')));
      } else if (state.phase === 'confirmed' && trip.revision > base.revision) {
        panel.append(command('review-latest', t('Review latest records'), () => {
          draft.base = baseOf(trip);
          draft.conflict = false;
          draft.error = '';
          render();
          focusDraft();
        }));
      }
    } else if (done) {
      panel.append(el('small', t('Visit already completed.')));
    } else if (delivered) {
      panel.append(el('small', index === undefined ? t('This visit is already on the chosen day.')
        : t('This visit is already in the requested position.')));
    } else if (!unavailable) {
      panel.append(command('compare-latest', type === 'move' ? t('Recompute proposal') : t('Compare with latest'), () => {
        draft.base = baseOf(state.trip);
        draft.conflict = false;
        draft.error = '';
        if (type === 'move') {
          draft.preview = null;
          void preview();
        } else render();
      }));
    }
  }
  const submit = command('submit', label, () => {
    try {
      if (type === 'move' && !draft.preview) return void preview();
      void client.apply(save(), base);
    } catch (error) {
      reportDraftError(draft, error.message);
      draft.invalidField = type === 'complete' ? 'actualDate' : type === 'settlement' ? 'amount' : 'name';
      renderDraft();
      panel.querySelector('[aria-invalid]')?.focus();
    }
  });
  submit.className = 'primary';
  submit.disabled = Boolean(stale || unavailable || draft.preview?.blockers.length);
  const row = el('div', null, 'line');
  row.append(submit, command('cancel', t('Cancel draft'), cancelDraft));
  panel.append(row);
  if (waiting) for (const control of panel.querySelectorAll('button,input,select')) control.disabled = true;
}

let proposalErrorScope;
let fileAttempt = 0;
function reviewFile() {
  const scope = state.scope;
  const tripId = state.trip.tripId;
  const wrapper = el('label', t('Review proposal file'));
  const file = el('input');
  file.type = 'file';
  file.id = 'shared-proposal';
  file.accept = '.json,application/json';
  const notice = el('small');
  notice.id = 'shared-proposal-error';
  function describe(input, message, announce) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', message.id);
    if (announce) message.role = 'alert';
    message.hidden = false;
    message.textContent = t('Choose a single move proposal for this trip.');
  }
  notice.hidden = true;
  if (proposalErrorScope === scope && scope) describe(file, notice, false);
  file.onchange = async () => {
    const source = file.files[0];
    if (!source) return;
    file.value = '';
    const attempt = ++fileAttempt;
    const current = () => attempt === fileAttempt && state.scope === scope && state.trip?.tripId === tripId
      && state.role !== 'viewer' && !draft && !state.pending && !state.refreshing && !state.trip.offlineDay;
    proposalErrorScope = null;
    file.removeAttribute('aria-invalid');
    file.removeAttribute('aria-describedby');
    notice.hidden = true;
    notice.removeAttribute('role');
    notice.textContent = '';
    try {
      if (source.size > 1024 * 1024) throw new Error();
      const proposal = JSON.parse(await source.text());
      if (!current()) return;
      if (proposal.tripId !== tripId || proposal.operations?.length !== 1
        || proposal.operations[0]?.type !== 'moveVisit') throw new Error();
      const { visitId, dayId, index } = proposal.operations[0];
      if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw new Error();
      begin({ type: 'move', title: () => t('Review move'), visitId, dayId, index });
      await preview(proposal);
    } catch {
      if (!current()) return;
      proposalErrorScope = scope;
      // A language change or background refresh may have rebuilt
      // the picker while the browser read the selected file.
      const input = byId('shared-proposal');
      const message = byId('shared-proposal-error');
      if (input && message) describe(input, message, true);
    }
  };
  wrapper.append(file);
  const group = document.createDocumentFragment();
  group.append(wrapper, notice);
  return group;
}

function itinerary(day, editable) {
  const { trip } = state;
  const { dayId, date, visits } = day;
  const number = day.offset + 1;
  const completed = new Set(trip.visitFacts.map(fact => fact.visitId));
  const reorder = visits.filter(visit => !completed.has(visit.visitId)).length > 1;
  const section = el('section');
  const heading = el('h2', [t('Day ') + number, calendarDate(date)].filter(Boolean).join(' · '));
  section.append(readingTarget('day:' + dayId, heading));
  if (day.scheduleEditable === false) section.append(el('small', t('Schedule changes are unavailable on this day.')));
  for (const visit of visits) {
    const { visitId, name, time, location, fixed } = visit;
    const row = el('article');
    const fact = trip.visitFacts.find(v => v.visitId === visitId);
    if (fact) row.append(el('p', name + t(' · visited ') + calendarDate(fact.actualDate)));
    else {
      row.append(el('strong', name), el('small', [time, location, fixed && t('Fixed')].filter(Boolean).join(' · ')));
      const details = travelDetails(visit);
      if (details) row.append(el('small', details));
      if (editable) {
        const tools = el('div', null, 'line');
        if (!trip.offlineDay && !fixed && day.scheduleEditable !== false) {
          tools.append(trigger(t('Edit schedule'), scheduleDraft(dayId, visit), t('Edit schedule {0}', name)));
        }
        if (!trip.offlineDay && (!fixed || state.role === 'owner')) tools.append(trigger(t('Rename'),
          { type: 'edit', title: () => t('Rename ') + name, visitId, name }, t('Rename ') + name));
        const target = trip.days.find(d => d.dayId !== dayId && d.scheduleEditable !== false);
        if (day.scheduleEditable !== false && !trip.offlineDay && !fixed && (target || reorder)) tools.append(trigger(t('Move'), {
          type: 'move', title: () => t('Move ') + name, visitId, dayId: target?.dayId ?? dayId, manual: true,
        }, t('Move ') + name));
        if (date) tools.append(trigger(t('Complete'), {
          type: 'complete', title: () => t('Complete ') + name, visitId, actualDate: date,
        }, t('Complete ') + name));
        row.append(tools);
      }
    }
    section.append(readingTarget('visit:' + visitId, row));
  }
  const bookings = trip.reservations?.filter(r => r.dayId === dayId) ?? [];
  if (bookings.length) section.append(el('h2', t('Reservations')));
  for (const r of bookings) {
    section.append(el('p', [r.name, t(r.status), calendarDate(r.date), r.time, r.timeZone].join(' · ')));
  }
  const payments = trip.expenses?.filter(e => e.dayId === dayId) ?? [];
  if (payments.length) section.append(readingTarget('paid:' + dayId, el('h2', t('Paid'))));
  for (const item of payments) {
    section.append(readingTarget('expense:' + item.expenseId, paymentDetails(trip, item)));
  }
  if (editable && !trip.offlineDay) {
    const tools = el('div', null, 'line');
    if (day.scheduleEditable !== false) tools.append(trigger(t('Add activity'), {
      type: 'add', title: () => t('Add activity for day ') + number, dayId, name: '',
    }, t('Add activity for day ') + number));
    if (day.delay && state.phase === 'confirmed') {
      tools.append(trigger(t('Compare after a delay'), {
        type: 'delay', title: () => t('Compare after a delay · Day ') + number, dayId,
        zone: day.delay.zone, baseTime: day.delay.startTime, delayMinutes: '0',
      }, t('Compare after a delay on day ') + number));
    }
    if (date && trip.currency && trip.travelers) tools.append(trigger(t('Add expense'),
      expenseDraft(state, dayId, number), t('Add expense for day ') + number));
    section.append(tools);
  }
  return section;
}

let suspendedFocus, previousScope, spendingOpenFor;

function availableControl(node) {
  return node?.isConnected && !node.disabled && !node.closest('[hidden],[inert]');
}

function render() {
  const focused = document.activeElement;
  const status = byId('status');
  // While access is checked the plan is absent. Remember only the control
  // identity and selection range, and stop tracking if the user moves on.
  const resume = focused === status && suspendedFocus;
  const target = resume || {
    key: [...openers].find(([, node]) => node === focused)?.[0],
    id: focused.id,
    field: panel.contains(focused) && focused.name,
    start: focused.selectionStart, end: focused.selectionEnd, direction: focused.selectionDirection,
  };
  suspendedFocus = undefined;
  openers.clear();
  readingTargets.clear();
  // The guest preview may contain another spending breakdown. Only
  // restore the current trip's disclosure, never a previous role's data.
  const scope = state.trip && state.scope + ':' + state.role + ':' + state.trip.tripId;
  const disclosure = byId('spending-details');
  if (disclosure) spendingOpenFor = disclosure.parentElement.open ? previousScope : undefined;
  if (scope !== spendingOpenFor) spendingOpenFor = undefined;
  previousScope = scope;
  renderPage();
  const next = byId('summary').querySelector('.spending-summary summary');
  if (next) {
    next.id = 'spending-details';
    next.parentElement.open = Boolean(scope && spendingOpenFor === scope);
  }
  // Reattaching the same print button after a live edit can leave focus on the body.
  if (!resume && document.activeElement === focused && availableControl(focused)) return;
  const { key, id, field, start, end, direction } = target;
  const match = key ? openers.get(key) : id ? byId(id)
    : field && [...panel.querySelectorAll('input,select')].find(item => item.name === field);
  if (availableControl(match)) {
    match.focus({ preventScroll: true });
    if (field && start != null) match.setSelectionRange(start, end, direction);
    return;
  }
  const fallback = byId('draft-heading') ?? byId('hidden-draft') ?? byId('shared-title') ?? status;
  if (fallback === status && state.refreshing && state.trip) suspendedFocus = target;
  fallback.focus({ preventScroll: true });
}

function renderPage() {
  const print = sharedPrinter(state);
  const { phase, trip, role, change } = state;
  const status = byId('status'), summary = byId('summary'), plan = byId('plan');
  const labels = { refreshFailed: state.pending
    ? t('Access check failed · change unconfirmed · select Retry') : t('Access check failed · select Retry'),
    loading: t('Connecting…'), confirmed: t('Confirmed'), offline: t('Offline · last confirmed plan'),
    pending: t('Pending · waiting for confirmation'), signingOut: t('Signing out…'), signedOut: t('Signed out'), denied: t('Access ended'),
    signOutIncomplete: t('Sign-out incomplete. Sign out of the host and clear site data on this device.'),
    conflict: t('Conflict · compare your draft'), rejected: t('Change rejected'), closed: t('Closed') };
  const conflict = draft && trip && (draft.conflict || (!state.pending && draft.base.revision !== trip.revision));
  const label = state.refreshing && phase === 'offline' ? t('Offline · waiting to check access')
    : phase === 'confirmed' && state.skippedEdit ? labels.rejected
    : phase === 'confirmed' && conflict ? t('Conflict · draft not saved') : labels[phase];
  status.className = phase === 'confirmed' && !conflict && !state.skippedEdit ? 'line' : 'line waiting';
  status.tabIndex = -1;
  status.replaceChildren(el('strong', label));
  if (state.refreshing || phase === 'pending' || phase === 'offline') status.append(command('retry', t('Retry'), client.retry));
  summary.replaceChildren();
  plan.replaceChildren();
  if (state.refreshing && !state.showSavedDay) {
    // Keep the draft in memory, outside the page, until its scope is verified.
    return hideDraft();
  }
  if (!trip) {
    proposalErrorScope = null;
    fileAttempt++;
    clearDraft();
    signOut.hidden = ['closed', 'denied', 'signingOut', 'signedOut', 'signOutIncomplete'].includes(phase);
    return;
  }
  if (role === 'viewer' || state.scope !== proposalErrorScope) proposalErrorScope = null;
  if (role === 'viewer') clearDraft();
  if (change) status.append(el('span', t(change)));
  const meta = el('div', null, 'line');
  meta.append(el('span', t('Revision ') + trip.revision), el('span', t('Route ') + trip.routeRevision),
    el('span', t('Visits ') + trip.factsRevision), el('span', t(role)));
  summary.append(Object.assign(el('h1', trip.title), { id: 'shared-title', tabIndex: -1 }), meta, el('small', t('Active version ') + trip.currentVersionId));
  if (state.travelerVersion && !trip.offlineDay) {
    const person = state.traveler;
    summary.append(el('small', person ? t('Your traveler · ') + t('Traveler ') + person.number
      + (person.name ? ' · ' + person.name : '') : t('Your traveler is unresolved.')));
  }
  if (print) summary.append(print);
  if (trip.spending && trip.currency) summary.append(spendingSummary(trip, {
    owner: role === 'owner', trigger: phase === 'confirmed' && !state.pending && !draft ? trigger : null,
  }));
  const scenario = trip.selectedScenario;
  if (scenario) summary.append(el('small', t('Scenario ') + scenario.scenarioId + ' · ' + scenario.revisionId));
  const editable = role !== 'viewer' && !state.pending && !draft;
  // The same caveat applies to every stop without reservation access.
  // Never identify which stop might have a private booking.
  const pending = state.pending?.operation;
  const queued = pending?.type === 'complete' && !['conflict', 'rejected'].includes(phase)
    ? [{ visitId: pending.visitId, actualDate: pending.actualDate }] : [];
  // Only Today can advance a saved stop optimistically. Keep the trip,
  // full itinerary and confirmed facts unchanged until the host replies.
  const facts = trip.offlineDay ? [...trip.visitFacts, ...queued] : trip.visitFacts;
  summary.append(todayCard({ ...trip, visitFacts: facts, itineraryOnly: !Array.isArray(trip.reservations) }, {
    offline: Boolean(trip.offlineDay || phase === 'offline'), queued,
    queueState: 'automatic',
    complete: editable && (phase === 'confirmed' || trip.offlineDay)
      ? ({ stop, clock }) => client.apply({ type: 'complete', visitId: stop.visitId, actualDate: clock.date })
      : undefined,
  }));
  if (editable && !trip.offlineDay) {
    summary.append(reviewFile());
    if (trip.undo) {
      const title = () => trip.undo === 'approval' ? t('Undo approved change') : t('Undo last edit');
      summary.append(trigger(title(), { type: 'undo', title, undoKind: trip.undo }));
    }
  }
  for (const day of trip.days) plan.append(itinerary(day, editable));
  if (trip.pendingVisits?.length) {
    const pending = el('section');
    pending.append(el('h2', t('Pending visits')));
    for (const name of trip.pendingVisits) pending.append(el('p', name));
    plan.append(readingTarget('pending-visits', pending));
  }
  renderDraft();
}

// Optional features are mounted by the host's shared entry module. The file
// planner never imports this page or creates a connection.
export function mountSharedTrip({
  snapshot, pending, wait, request, readSavedDay, canReplay, onChange, onConfirmed, onPending, onExit, beforeSignOut, mount, mountOffline,
} = {}) {
  if (client) throw new Error('A shared trip is already mounted.');
  const extensions = byId('extensions');
  const offline = el('div');
  extensions.before(offline);
  const events = new AbortController();
  let sessionEvents;
  try {
    sessionEvents = new BroadcastChannel('travel-planner:shared-session');
    sessionEvents.onmessage = ({ data }) => {
      if (data === 'signedOut' || (data?.denied && data.denied === state?.scope)) client.close();
    };
  } catch { /* Storage partitioning may prevent cross-tab notifications. */ }
  let rejectedCompletion, extensionFocus;
  client = createSyncClient({
    request, readSavedDay, canReplay, onConfirmed, onPending,
    onExit(reason, scope) {
      events.abort();
      if (reason === 'signedOut') sessionEvents?.postMessage('signedOut');
      if (reason === 'denied' && scope) sessionEvents?.postMessage({ denied: scope });
      sessionEvents?.close();
      return onExit?.(reason, scope);
    },
    onChange(next) {
      const submitted = state?.pending && next.phase === 'confirmed' && draft;
      const reviewed = ['conflict', 'rejected'].includes(state?.phase) && next.phase === 'confirmed';
      const here = panel.contains(document.activeElement);
      const resume = readingPosition();
      if (submitted) clearDraft();
      if (!draft && state?.pending?.operation.type === 'complete' && ['conflict', 'rejected'].includes(next.phase)) {
        rejectedCompletion = state.pending;
      }
      if (rejectedCompletion && next.trip && next.phase === 'confirmed') {
        const { operation, base } = rejectedCompletion;
        const visit = next.trip.days.flatMap(d => d.visits).find(v => v.visitId === operation.visitId);
        draft = { ...operation, base, title: () => t('Complete ') + (visit?.name || t('visit')), conflict: true };
        rejectedCompletion = undefined;
      }
      if (draft && next.phase === 'conflict') draft.conflict = true;
      if (draft && next.phase === 'rejected') {
        reportDraftError(draft, next.protectedDetails ? 'This change affects protected details. Ask the owner to review it.'
          : 'The change was rejected. Check your draft.', false);
        if (draft.type === 'delay' || draft.type === 'reschedule') draft.conflict = true;
        if (draft.type === 'expense') {
          draft.review = null;
          draft.rejected = true;
        }
      }
      // A rejected edit triggers a scoped re-read. Keep the owner inputs
      // suspended until it succeeds, unless access itself has changed.
      const rechecking = state?.pending && next.role === state.role && next.scope === state.scope
        && ['conflict', 'rejected'].includes(next.phase);
      state = next;
      render();
      const checking = rechecking || state.refreshing || ['loading', 'offline', 'pending'].includes(state.phase);
      const status = byId('status');
      if (checking && extensions.contains(document.activeElement)) {
        // Keep the mounted node so pending replies can change its label
        // or role while the panel is temporarily outside the focus order.
        const control = document.activeElement;
        extensionFocus = { control, scope: state.scope, hadResult: control.hasAttribute('data-access-result') };
        status.focus({ preventScroll: true });
      } else if (document.activeElement !== status) extensionFocus = null;
      extensions.hidden = Boolean(checking);
      offline.hidden = state.refreshing && !state.showSavedDay;
      if (state.trip) {
        const context = { client, state };
        mountOffline?.(offline, context);
        // Preserve the mounted fields behind the access check. On success
        // the host revalidates each panel's role, features and revision.
        if (!checking) mount?.(extensions, context);
      } else {
        offline.replaceChildren();
        extensions.replaceChildren();
      }
      if (extensionFocus && (!checking || !state.trip)) {
        const { control, scope, hadResult } = extensionFocus;
        extensionFocus = null;
        if (state.trip && state.scope === scope && document.activeElement === status) {
          const available = extensions.contains(control) && !control.disabled && !control.closest('[hidden],[inert]');
          const loaded = available && control.matches('[role=status]') && !control.textContent;
          // A result delivered while hidden could not announce itself.
          // On resume, read it once instead of returning to the heading.
          const settled = available && !hadResult && control.hasAttribute('data-access-result');
          const target = loaded ? control.parentElement.querySelector('input:not(:disabled)')
            : settled ? control.nextElementSibling : control;
          if (available && target) target.focus({ preventScroll: true });
          else byId('shared-title')?.focus({ preventScroll: true });
        }
      }
      onChange?.(next);
      if (submitted && here) returnToPlan(submitted);
      else if (reviewed && here && draft && [document.body, byId('draft-heading')].includes(document.activeElement)) {
        const error = byId('draft-error');
        if (error) error.focus();
        else focusDraft();
      } else resume?.();
    },
  });
  signOut.onclick = () => {
    if (beforeSignOut && !beforeSignOut()) return;
    return client.signOut().catch(() => {
      // The client has stopped. Keep just the warning phase so a language
      // change cannot dismiss the instructions for clearing the device.
      state = { phase: 'signOutIncomplete' };
      render();
    });
  };
  const visibility = () => client.setHidden(document.hidden);
  const { signal } = events;
  document.addEventListener('pointerup', event => {
    if (!draft) return;
    draft.reading = undefined;
    if ((!draft.loading && !state.pending) || panel.contains(event.target)) return;
    // WebKit can leave the waiting heading focused after tapping plain text.
    if (panel.contains(document.activeElement)) document.activeElement.blur();
    draft.reading = [...readingTargets].find(([, node]) => node.contains(event.target))?.[0];
  }, { signal });
  window.addEventListener('online', client.connected, { signal });
  window.addEventListener('offline', client.disconnected, { signal });
  window.addEventListener('pagehide', client.close, { signal });
  document.addEventListener('visibilitychange', visibility, { signal });
  visibility();
  void client.start({ snapshot, pending, wait });
  return client;
}
