import { baseOf, createSyncClient } from './client.mjs';

const byId = name => document.getElementById(name);
const panel = byId('draft');
const signOut = byId('sign-out');
let state, draft, client;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, click, name) {
  const button = el('button', label);
  if (name) button.setAttribute('aria-label', name);
  button.onclick = click;
  return button;
}

function input(label, key, type = 'text', options) {
  const field = el('label', label);
  const control = el(type === 'select' ? 'select' : 'input');
  if (options) {
    for (const [value, text] of options) control.add(new Option(text, value));
  } else control.type = type;
  control.value = draft[key] ?? '';
  control.oninput = () => { draft[key] = control.value; };
  field.append(control);
  panel.append(field);
  return control;
}

function amount(minor) {
  const { currency } = state.trip;
  if (!currency || minor == null) return 'Unknown';
  const format = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' });
  return format.format(minor / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function expenseAmount(value) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: state.trip.currency })
    .resolvedOptions().maximumFractionDigits;
  const [whole, part = ''] = value.trim().split('.');
  const minor = Number(whole + part.padEnd(digits, '0'));
  if (!/^\d+(\.\d+)?$/.test(value.trim()) || part.length > digits || !Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error('Check the amount and currency.');
  }
  return minor;
}

function hideDraft() {
  panel.hidden = true;
  panel.replaceChildren();
}

function clearDraft() {
  draft = undefined;
  hideDraft();
}

function begin(fields) {
  if (state.pending || state.role === 'viewer' || draft) return;
  draft = { ...fields, base: baseOf(state.trip) };
  if (state.trip.offlineDay) draft.savedDayId = state.trip.days[0].dayId;
  render();
  panel.scrollIntoView({ block: 'start' });
}

function boundMove() {
  const { revision, currentVersionId, ...revisions } = draft.base;
  const { visitId, dayId, index } = draft;
  return {
    schemaVersion: 1, tripId: state.trip.tripId, parentVersionId: currentVersionId, ...revisions,
    idempotencyKey: crypto.randomUUID(),
    operations: [{ type: 'moveVisit', visitId, dayId, ...(index !== undefined && { index }) }],
  };
}

async function preview(proposal = boundMove()) {
  const current = draft;
  current.loading = true;
  current.error = '';
  renderDraft();
  try {
    const result = await client.preview(proposal);
    if (draft !== current) return;
    if (result.replayed) current.error = 'Already applied. Close this draft.';
    else current.preview = result;
  } catch {
    current.error = 'Cannot review this version. Check the latest trip and recompute.';
    current.conflict = true;
  } finally {
    if (draft === current) {
      current.loading = false;
      renderDraft();
    }
  }
}

function comparison(preview) {
  for (const { offset, before, after } of preview.days) {
    const order = route => route.visits.map(v => v.name).join(' → ') || 'Open day';
    panel.append(el('h2', 'Day ' + (offset + 1)), el('p', order(before) + ' → ' + order(after)));
  }
  const { incomplete, knownDeltaMinor } = preview.forecast;
  panel.append(el('p', (incomplete ? 'Incomplete prices · known change ' : 'Forecast change · ') + amount(knownDeltaMinor)));
  for (const text of [...preview.blockers, ...preview.warnings]) panel.append(el('small', text));
}

function focusDraft() {
  const heading = panel.querySelector('h2');
  if (!heading) return;
  heading.tabIndex = -1;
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
  renderDraft();
  try {
    current.report = await client.delay(current.base, current.query);
  } catch (error) {
    current.conflict = error.status === 409;
    current.error = current.conflict ? 'The plan changed. Check the latest day before comparing again.'
      : 'Cannot compare. Check the connection, upcoming departure, delay and saved route settings.';
  } finally {
    if (draft === current) {
      current.loading = false;
      renderDraft();
      focusDraft();
    }
  }
}

function renderDelay(stale, waiting) {
  const { report, selected, query, base } = draft;
  const minutes = value => value == null ? 'Unknown' : value + ' min';
  function route(title, option) {
    const { slackMinutes } = option;
    const margin = slackMinutes == null ? 'Unknown margin' : slackMinutes < 0 ? minutes(-slackMinutes) + ' late'
      : slackMinutes === 0 ? 'Tight fit' : minutes(slackMinutes) + ' left';
    const row = el('article');
    row.append(el('h3', title), el('p', option.stops.join(' → ')),
      el('strong', minutes(option.durationMinutes) + ' · ' + margin),
      el('small', [minutes(option.walkingMinutes) + ' walking', minutes(option.travelMinutes) + ' total travel',
        minutes(option.visitMinutes) + ' visiting', minutes(option.waitMinutes) + ' wait',
        minutes(option.restMinutes) + ' rest'].join(' · ')));
    if (option.latestStart) row.append(el('small', 'Latest start · ' + option.latestStart));
    for (const warning of option.warnings) row.append(el('small', warning));
    panel.append(row);
    return row;
  }
  const cancel = action(report ? 'Decline' : 'Cancel draft', () => { clearDraft(); render(); });
  const controls = el('div', null, 'line');
  if (waiting) {
    const status = el('p', draft.loading ? 'Comparing routes…' : 'Waiting for confirmation…');
    status.role = 'status';
    panel.append(status);
  }
  if (!report) {
    panel.append(el('p', 'Use the saved starting location. Enter the local departure time or add a delay to it.'));
    input('Local time · ' + draft.zone, 'baseTime', 'time');
    Object.assign(input('Delay (min)', 'delayMinutes', 'number'), { min: 0, max: 1439 });
    if (!stale) controls.append(action('Compare options', compareDelay));
  } else {
    const { startTime, zone, target, targetTime, targetZone, dueBy, availableMinutes, bufferMinutes } = report;
    if (selected) panel.append(el('h3', 'Review shared changes'));
    panel.append(el('p', 'Start at ' + startTime + ' ' + zone + ' · ' + minutes(availableMinutes) + ' available'),
      el('p', target + ' starts at ' + targetTime + ' ' + targetZone + '. Arrive by ' + dueBy + ' ' + zone
        + ' · ' + minutes(bufferMinutes) + ' entry buffer.'));
    route('Original route', report.original);
    for (const option of selected ? [selected] : report.options) {
      const title = option.kind === 'walk' ? 'Walk less' : 'Keep one more stop';
      const row = route(title, option);
      const prefix = option.incomplete ? 'Incomplete prices · known change ' : 'Forecast change · ';
      row.append(el('p', prefix + amount(option.knownDeltaMinor)));
      if (option.pending.length) row.append(el('p', 'Pending · ' + option.pending.join(', ')));
      if (!option.candidateId) row.append(el('small', 'This route cannot be verified.'));
      else if (!selected) row.append(action('Review ' + title, () => {
        draft.selected = option;
        renderDraft();
        focusDraft();
      }));
    }
    if (selected) {
      panel.append(el('p', 'Approval updates the shared itinerary. Skipped stops stay pending. Reservations stay unchanged.'));
      const submit = action('Approve changes', () => {
        void client.apply({ type: 'approveDelay', candidateId: selected.candidateId, query }, base);
      });
      submit.className = 'primary';
      controls.append(submit);
    }
    controls.append(action(selected ? 'Back to options' : 'Change timing', () => {
      if (selected) draft.selected = null;
      else draft.report = null;
      renderDraft();
      focusDraft();
    }));
  }
  panel.append(controls);
  if (draft.error) panel.append(el('p', draft.error, 'notice'));
  const offline = state.phase === 'offline';
  if (stale || waiting || offline) {
    for (const control of panel.querySelectorAll('button,input')) control.disabled = true;
  }
  if (stale) {
    panel.append(el('p', 'Review the latest plan and departure time before approving.', 'notice'));
    if (!waiting && !offline) controls.append(action('Recompute options', compareDelay));
  }
  if (!waiting) controls.append(cancel);
}

function renderDraft() {
  if (!draft) return clearDraft();
  if (state.refreshing && !state.showSavedDay) return hideDraft();
  const { type, visitId, dayId, base, index } = draft;
  // The resumed read may already contain this tab's unacknowledged write.
  // Only the replay receipt can settle that edit or establish a conflict.
  const stale = draft.conflict || (!state.pending && base.revision !== state.trip.revision);
  const waiting = Boolean(state.pending || draft.loading);
  const latest = state.trip.days.flatMap(d => d.visits).find(v => v.visitId === visitId);
  if (state.showSavedDay && (draft.savedDayId !== state.trip.days[0].dayId || type !== 'complete' || !latest)) {
    if (waiting) return hideDraft();
    panel.hidden = false;
    panel.replaceChildren(el('p', 'An unsaved draft is waiting for reconnection. Discard it to complete a visit offline.'),
      action('Discard hidden draft', () => { clearDraft(); render(); }));
    return;
  }
  panel.hidden = false;
  panel.replaceChildren(el('h2', state.showSavedDay ? 'Complete ' + latest.name : draft.title));
  if (type === 'delay') return renderDelay(stale, waiting);
  const destination = type === 'move' ? state.trip.days.find(day => day.dayId === dayId) : undefined;
  const position = destination?.visits.findIndex(visit => visit.visitId === visitId) ?? -1;
  const delivered = position >= 0 && (index === undefined || position === index);
  // moveVisit removes the source before inserting at the requested index.
  const unavailable = index !== undefined &&
    (!destination || index > destination.visits.length - (position >= 0 ? 1 : 0));
  let save, label;
  switch (type) {
    case 'edit':
    case 'add':
      input('Activity name', 'name');
      label = 'Save activity';
      save = () => {
        const name = draft.name?.trim();
        if (!name) throw new Error('Enter an activity name.');
        return type === 'edit' ? { type, visitId, changes: { name } } : { type, dayId, visit: { name } };
      };
      break;
    case 'move':
      if (index !== undefined && destination) {
        panel.append(el('p', 'Day ' + (destination.offset + 1) + ' · Position ' + (index + 1)));
      }
      if (draft.preview) {
        comparison(draft.preview);
        label = 'Approve move';
        save = () => ({ type: 'approve', preview: draft.preview });
      } else {
        if (index === undefined) {
          input('Move to day', 'dayId', 'select', state.trip.days.map(d => [d.dayId, 'Day ' + (d.offset + 1)]));
        }
        label = 'Review move';
      }
      break;
    case 'complete':
      input('Actual date', 'actualDate', 'date');
      label = 'Confirm visit';
      save = () => {
        const { actualDate } = draft;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(actualDate) || !Number.isFinite(Date.parse(actualDate))
            || new Date(actualDate).toISOString().slice(0, 10) !== actualDate) {
          throw new Error('Choose a valid completion date.');
        }
        return { type, visitId, actualDate };
      };
      break;
    case 'expense':
      input('Description', 'description');
      input('Amount', 'amount');
      panel.append(el('small', state.trip.currency + ' · Record a payment made by the first traveler.'));
      label = 'Save expense';
      save = () => ({ type, dayId, expense: { expenseId: crypto.randomUUID(),
        description: draft.description.trim(), amountMinor: expenseAmount(draft.amount) } });
      break;
    case 'undo':
      panel.append(el('p', 'Restore the earlier route and keep later visit records and payments.'));
      panel.append(el('small', 'Visits to keep · ' + state.trip.visitFacts.length
        + ' · Payments to keep · ' + state.trip.expenses.length));
      label = 'Confirm undo';
      save = () => ({ type });
      break;
  }
  if (draft.error && !unavailable && !(stale && delivered)) panel.append(el('p', draft.error, 'notice'));
  if (unavailable) {
    panel.append(el('p', 'Position ' + (index + 1) + ' is no longer available. Cancel this draft and review a revised proposal.', 'notice'));
  }
  if (stale) {
    const message = latest ? ' Latest name · ' + latest.name : '';
    panel.append(el('p', 'The shared plan changed. Your draft has been kept.' + message, 'notice'));
    const done = state.trip.visitFacts.some(fact => fact.visitId === visitId);
    if (type === 'undo') {
      const { trip } = state;
      // A later route can have its own undo, even one of the same kind.
      if (base.currentVersionId !== trip.currentVersionId || base.routeRevision !== trip.routeRevision
          || draft.undoKind !== trip.undo) {
        panel.append(el('small', 'A newer route replaced this change. Cancel the draft to review the latest route.'));
      } else if (state.phase === 'confirmed' && trip.revision > base.revision) {
        panel.append(action('Review latest records', () => {
          draft.base = baseOf(trip);
          draft.conflict = false;
          draft.error = '';
          render();
          focusDraft();
        }));
      }
    } else if (done) {
      panel.append(el('small', 'Visit already completed.'));
    } else if (delivered) {
      panel.append(el('small', index === undefined ? 'This visit is already on the chosen day.'
        : 'This visit is already in the requested position.'));
    } else if (!unavailable) {
      panel.append(action(type === 'move' ? 'Recompute proposal' : 'Compare with latest', () => {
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
  const submit = action(label, () => {
    try {
      if (type === 'move' && !draft.preview) return void preview();
      void client.apply(save(), base);
    } catch (error) {
      draft.error = error.message;
      renderDraft();
    }
  });
  submit.className = 'primary';
  submit.disabled = Boolean(stale || unavailable || draft.preview?.blockers.length);
  const row = el('div', null, 'line');
  row.append(submit, action('Cancel draft', () => { clearDraft(); render(); }));
  panel.append(row);
  if (waiting) for (const control of panel.querySelectorAll('button,input,select')) control.disabled = true;
}

function reviewFile() {
  const wrapper = el('label', 'Review proposal file');
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.onchange = async () => {
    const source = file.files[0];
    if (!source) return;
    try {
      if (source.size > 1024 * 1024) throw new Error();
      const proposal = JSON.parse(await source.text());
      if (proposal.tripId !== state.trip.tripId || proposal.operations?.length !== 1
        || proposal.operations[0]?.type !== 'moveVisit') throw new Error();
      const { visitId, dayId, index } = proposal.operations[0];
      if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw new Error();
      begin({ type: 'move', title: 'Review move', visitId, dayId, index });
      await preview(proposal);
    } catch {
      wrapper.append(el('small', 'Choose a single move proposal for this trip.'));
    }
  };
  wrapper.append(file);
  return wrapper;
}

function itinerary(day, editable) {
  const { trip } = state;
  const { dayId, date, visits } = day;
  const number = day.offset + 1;
  const section = el('section');
  section.append(el('h2', ['Day ' + number, date].filter(Boolean).join(' · ')));
  for (const { visitId, name, time, location, fixed } of visits) {
    const row = el('article');
    const fact = trip.visitFacts.find(v => v.visitId === visitId);
    if (fact) row.append(el('p', name + ' · visited ' + fact.actualDate));
    else {
      row.append(el('strong', name), el('small', [time, location, fixed && 'Fixed'].filter(Boolean).join(' · ')));
      if (editable) {
        const tools = el('div', null, 'line');
        if (!trip.offlineDay) tools.append(action('Rename', () => begin({ type: 'edit', title: 'Rename ' + name, visitId, name }), 'Rename ' + name));
        const target = trip.days.find(d => d.dayId !== dayId);
        if (target && !fixed) tools.append(action('Move', () => begin({
          type: 'move', title: 'Move ' + name, visitId, dayId: target.dayId,
        }), 'Move ' + name));
        if (date) tools.append(action('Complete', () => begin({
          type: 'complete', title: 'Complete ' + name, visitId, actualDate: date,
        }), 'Complete ' + name));
        row.append(tools);
      }
    }
    section.append(row);
  }
  const payments = trip.expenses.filter(e => e.dayId === dayId);
  if (payments.length) section.append(el('h2', 'Paid'));
  for (const item of payments) {
    const line = el('p', null, 'line');
    line.append(el('span', item.description), el('strong', amount(item.amountMinor)));
    section.append(line);
  }
  if (editable && !trip.offlineDay) {
    const tools = el('div', null, 'line');
    tools.append(action('Add activity', () => begin({
      type: 'add', title: 'Day ' + number, dayId, name: '',
    }), 'Add activity for day ' + number));
    if (day.delay && state.phase === 'confirmed') {
      tools.append(action('Compare after a delay', () => {
        begin({ type: 'delay', title: 'Compare after a delay · Day ' + number, dayId,
          zone: day.delay.zone, baseTime: day.delay.startTime, delayMinutes: '0' });
        focusDraft();
      }, 'Compare after a delay on day ' + number));
    }
    if (date && trip.currency) tools.append(action('Add expense', () => begin({
      type: 'expense', title: 'Day ' + number, dayId, amount: '', description: '',
    }), 'Add expense for day ' + number));
    section.append(tools);
  }
  return section;
}

function render() {
  const { phase, trip, role, change } = state;
  const status = byId('status'), summary = byId('summary'), plan = byId('plan');
  const labels = { refreshFailed: state.pending
    ? 'Access check failed · change unconfirmed · select Retry' : 'Access check failed · select Retry',
    loading: 'Connecting…', confirmed: 'Confirmed', offline: 'Offline · last confirmed plan',
    pending: 'Pending · waiting for confirmation', signingOut: 'Signing out…', signedOut: 'Signed out', denied: 'Access ended',
    conflict: 'Conflict · compare your draft', rejected: 'Change rejected', closed: 'Closed' };
  const conflict = draft && trip && (draft.conflict || (!state.pending && draft.base.revision !== trip.revision));
  const label = state.refreshing && phase === 'offline' ? 'Offline · waiting to check access'
    : phase === 'confirmed' && state.skippedEdit ? labels.rejected
    : phase === 'confirmed' && conflict ? 'Conflict · draft not saved' : labels[phase];
  status.className = phase === 'confirmed' && !conflict && !state.skippedEdit ? 'line' : 'line waiting';
  status.replaceChildren(el('strong', label));
  if (state.refreshing || phase === 'pending' || phase === 'offline') status.append(action('Retry', client.retry));
  summary.replaceChildren();
  plan.replaceChildren();
  if (state.refreshing && !state.showSavedDay) {
    // Keep the draft in memory, outside the page, until its scope is verified.
    return hideDraft();
  }
  if (!trip) {
    clearDraft();
    signOut.hidden = ['closed', 'denied', 'signingOut', 'signedOut'].includes(phase);
    return;
  }
  if (role === 'viewer') clearDraft();
  if (change) status.append(el('span', change));
  const meta = el('div', null, 'line');
  meta.append(el('span', 'Revision ' + trip.revision), el('span', 'Route ' + trip.routeRevision),
    el('span', 'Visits ' + trip.factsRevision), el('span', role));
  summary.append(el('h1', trip.title), meta, el('small', 'Active version ' + trip.currentVersionId));
  const scenario = trip.selectedScenario;
  if (scenario) summary.append(el('small', 'Scenario ' + scenario.scenarioId + ' · ' + scenario.revisionId));
  const editable = role !== 'viewer' && !state.pending && !draft;
  if (editable && !trip.offlineDay) {
    summary.append(reviewFile());
    if (trip.undo) {
      const title = trip.undo === 'approval' ? 'Undo approved change' : 'Undo last edit';
      summary.append(action(title, () => begin({ type: 'undo', title, undoKind: trip.undo })));
    }
  }
  for (const day of trip.days) plan.append(itinerary(day, editable));
  if (trip.pendingVisits?.length) {
    const pending = el('section');
    pending.append(el('h2', 'Pending visits'));
    for (const name of trip.pendingVisits) pending.append(el('p', name));
    plan.append(pending);
  }
  renderDraft();
}

// Optional features are mounted by the host's shared entry module. The file
// planner never imports this page or creates a connection.
export function mountSharedTrip({
  snapshot, pending, wait, request, readSavedDay, canReplay, onChange, onConfirmed, onPending, onExit, mount, mountOffline,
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
  let rejectedCompletion;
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
      if (state?.pending && next.phase === 'confirmed') clearDraft();
      if (!draft && state?.pending?.operation.type === 'complete' && ['conflict', 'rejected'].includes(next.phase)) {
        rejectedCompletion = state.pending;
      }
      if (rejectedCompletion && next.trip && next.phase === 'confirmed') {
        const { operation, base } = rejectedCompletion;
        const visit = next.trip.days.flatMap(d => d.visits).find(v => v.visitId === operation.visitId);
        draft = { ...operation, base, title: 'Complete ' + (visit?.name || 'visit'), conflict: true };
        rejectedCompletion = undefined;
      }
      if (draft && next.phase === 'conflict') draft.conflict = true;
      if (draft && next.phase === 'rejected') {
        draft.error = 'The change was rejected. Check your draft.';
        if (draft.type === 'delay') draft.conflict = true;
      }
      // A rejected edit triggers a scoped re-read. Keep the owner inputs
      // suspended until it succeeds, unless access itself has changed.
      const rechecking = state?.pending && next.role === state.role && next.scope === state.scope
        && ['conflict', 'rejected'].includes(next.phase);
      state = next;
      render();
      const checking = rechecking || state.refreshing || ['loading', 'offline', 'pending'].includes(state.phase);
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
      onChange?.(next);
    },
  });
  signOut.onclick = () => client.signOut().catch(() => {
    byId('status').textContent = 'Sign-out incomplete. Sign out of the host and clear site data on this device.';
  });
  const visibility = () => client.setHidden(document.hidden);
  const { signal } = events;
  window.addEventListener('online', client.connected, { signal });
  window.addEventListener('offline', client.disconnected, { signal });
  window.addEventListener('pagehide', client.close, { signal });
  document.addEventListener('visibilitychange', visibility, { signal });
  visibility();
  void client.start({ snapshot, pending, wait });
  return client;
}
