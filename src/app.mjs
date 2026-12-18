import { planner } from './i18n/planner.mjs';
import { bindText, installLanguage, t } from './i18n/language.mjs';
import { site } from './ui/site.mjs';
import { forecastExport } from './domain/forecast.mjs';
import { tripLegs } from './domain/routes.mjs';
import { clearWeather } from './storage/weather.mjs';
import { createWishlist } from './ui/wishlist.mjs';
import { requireFields } from './domain/validation.mjs';
import { fromBackup, toBackup } from './domain/trips.mjs';
import { loadExample, readTemplate } from './integrations/templates.mjs';
import { showTrips, showPreview, reportError } from './ui/views.mjs';
import { clearOperators } from './ui/transport.mjs';
import { createPreferences } from './ui/preferences.mjs';
import { printAvailability } from './ui/print.mjs';
import { showTrip, tripForm } from './ui/trips.mjs';

const byId = id => document.getElementById(id);
const storage = site.createTripStorage();
const preferences = createPreferences();
const wishlist = createWishlist({ storage, save });
const workspace = byId('workspace');
const library = byId('library');

let activeTrip;

// The print command can run before a trip is opened or after access is restricted.
function printHint() {
  const control = workspace.querySelector('#print-itinerary');
  const availability = activeTrip && printAvailability(control);
  document.body.dataset.printHint = availability === 'ready' ? t('Use Print itinerary to choose what to include.')
    : availability === 'disabled' && !activeTrip.days.length ? t('Printing requires at least one trip day.')
    : t('Open a trip with at least one day to print an itinerary.');
}

// Keep private trip names in the workspace, outside tab titles and history.
function tabTitle() {
  printHint();
  document.title = activeTrip ? t('Trip · Travel Planner') : t('My trips · Travel Planner');
}

// Retain only inline controls during a synchronous translation of the
// same trip and day. The sharing panel stays mounted with its own state.
function redrawTrip() {
  const day = Number(workspace.querySelector('select[name=day]')?.value ?? 0);
  const panels = new Map();
  for (const panel of workspace.querySelectorAll('details[id]')) {
    if (!panel.closest('.sharing')) panels.set(panel.id, panel.open);
  }
  const operators = new Map([...workspace.querySelectorAll('.leg input[type=url]')]
    .map(input => [input.closest('details').id, input.value]));
  const stop = workspace.querySelector('select[name=stop]')?.value;
  display(activeTrip, day, true);
  for (const input of workspace.querySelectorAll('.leg input[type=url]')) {
    const id = input.closest('details').id;
    if (operators.has(id)) input.value = operators.get(id);
  }
  const picker = workspace.querySelector('select[name=stop]');
  if (picker && stop) picker.value = stop;
  // Opening Weather now refreshes the restored stop instead of the first.
  for (const panel of workspace.querySelectorAll('details[id]')) {
    if (panels.has(panel.id)) panel.open = panels.get(panel.id);
  }
}

function start(config) {
  window.addEventListener('beforeprint', printHint);
  installLanguage({ ...planner, ...site.messages }, () => {
    tabTitle();
    if (activeTrip) redrawTrip();
    else {
      document.querySelector('h1').textContent = t('My trips');
      if (!library.hidden) byId('trip-search').oninput?.();
    }
    byId('language').focus({ preventScroll: true });
  });
  tabTitle();
  requireFields(config, ['version', 'storage', 'example']);
  if (config.version !== '1' || config.storage !== site.mode || !['true', 'false'].includes(config.example)) {
    throw new TypeError(t('Unsupported configuration.'));
  }
  for (const [id, type] of [['currencies', 'currency'], ['zones', 'timeZone']]) {
    byId(id).append(...Intl.supportedValuesOf(type).map(value => new Option(value, value)));
  }
  byId('wishlist').onclick = wishlist.open;
  byId('profile').onclick = preferences.editProfile;
  byId('create').onclick = () => tripForm(null, false, save, preferences);
  byId('idea').onclick = () => tripForm(null, true, save, preferences);
  const input = byId('restore-file');
  byId('restore').onclick = () => input.click();
  input.onchange = async () => {
    const [file] = input.files;
    input.value = '';
    if (!file) return;
    reportError('');
    try {
      const trip = fromBackup(JSON.parse(await file.text()));
      await save(trip);
    } catch {
      reportError(() => t('Restore failed. Check the backup version and contents. An existing trip cannot be overwritten.'));
    }
  };
  site.setup?.({ home, isEditing });
  home(site.requestedTrip?.());
}

let statusTimer;
function storageStatus(read, pending = false) {
  clearTimeout(statusTimer);
  bindText(byId('storage-status'), read ?? (() => ''));
  if (read && !pending) statusTimer = setTimeout(() => storageStatus(), 4000);
}

function navigate(title, inTrip) {
  storageStatus();
  reportError('');
  const heading = document.querySelector('h1');
  heading.textContent = title;
  library.hidden = inTrip;
  byId('trip-actions').hidden = inTrip;
  workspace.hidden = !inTrip;
  heading.focus({ preventScroll: true });
}

let navigation = 0, arriving = 0;
function beginNavigation() {
  // Keep late failures separate from the destination's status and errors.
  // A pending load can finish without erasing the warning it just received.
  byId('earlier-save').hidden = true;
  byId('newer-save').hidden = true;
  arriving = ++navigation;
  return arriving;
}

const deferredNotices = [];
function afterNavigation(notify) {
  if (arriving) deferredNotices.push(notify);
  else notify();
}
function arrived(current) {
  if (current !== arriving) return;
  arriving = 0;
  // Publishing an outcome earlier would let navigate clear it or render a
  // list captured before the write while private settings were loading.
  for (const notify of deferredNotices.splice(0)) notify();
}

function renderLibrary(trips) {
  showTrips(trips, {
    onFile: file => preview(() => readTemplate(file)),
    onExample: document.documentElement.dataset.example === 'true' ? () => preview(loadExample) : null,
    onOpen: openTrip,
  });
}

// An edit or copy can finish after its source is gone. Refresh only the
// visible collection, keeping filters and any later navigation intact.
async function refreshVisibleLibrary(failure) {
  if (library.hidden) return;
  const current = navigation;
  try {
    const trips = await storage.listTrips();
    if (current === navigation && !library.hidden) renderLibrary(trips);
  } catch {
    if (current === navigation && !library.hidden) reportError(failure);
  }
}

function clearWorkspace() {
  activeTrip = null;
  tabTitle();
  workspace.hidden = true;
  workspace.replaceChildren();
  delete workspace.dataset.active;
}

async function home(requested) {
  byId('retry-library')?.remove();
  const current = beginNavigation();
  site.disconnectChat?.();
  // A slow list refresh can outlive a language change. Once we leave a
  // trip, no redraw should offer its editor again, especially after delete.
  if (activeTrip) {
    clearWorkspace();
    // Keep a pasted destination through a reload while the authorized
    // library and private settings are still loading.
    site.setTrip?.(typeof requested === 'string' ? requested : null);
  }
  document.querySelector('h1').textContent = t('My trips');
  storageStatus(() => site.loading ?? '');
  try {
    const [trips] = await Promise.all([storage.listTrips(), site.loadPrivate?.()]);
    if (current !== navigation) return;
    clearWorkspace();
    renderLibrary(trips);
    navigate(t('My trips'), false);
    window.scrollTo(0, 0);
    if (typeof requested === 'string' && trips.some(t => t.tripId === requested)) return openTrip(requested);
    site.setTrip?.(null);
    site.drafts?.offer({ trips, save, preferences, openTrip, storageStatus });
  } catch {
    if (current !== navigation) return;
    storageStatus();
    reportError(() => site.readError);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.id = 'retry-library';
    bindText(retry, () => t('Retry'));
    retry.onclick = () => home(requested);
    byId('error').after(retry);
    retry.focus({ preventScroll: true });
  } finally {
    arrived(current);
  }
}

async function openTrip(id, prepare = false) {
  const current = beginNavigation();
  storageStatus(() => site.loading ?? '');
  try {
    const trip = await storage.loadTrip(id);
    if (current !== navigation) return;
    if (!trip) return home();
    display(trip);
    if (prepare === true) {
      // Use the current trip so a recently completed task is never targeted.
      const details = workspace.querySelector('[data-preparation]');
      details.open = true;
      const task = details.querySelector('[data-open-task] button') ?? details.querySelector('summary');
      task.focus({ preventScroll: true });
      task.scrollIntoView({ block: 'center' });
    }
  } catch {
    if (current !== navigation) return;
    storageStatus();
    reportError(() => t('Could not open this trip. Reload to try again.'));
  } finally {
    arrived(current);
  }
}

function isEditing(completedPanel) {
  const poll = workspace.querySelector('#group-poll:not([hidden]):is([data-editing], [data-writing])');
  return Boolean(document.querySelector('dialog[open], .owner-conflict, #draft-recovery')
    || (poll && poll !== completedPanel)
    || workspace.querySelector('.sharing input[type=email]')?.value
    || [...workspace.querySelectorAll('.leg input[type=url]')].some(input => input.value !== input.defaultValue));
}

// A poll receipt confirms the revision, but only a fresh authorized load
// can supply the resulting trip. Never navigate back to a departed trip.
async function pollApplied(tripId, revision, panel) {
  if (activeTrip?.tripId !== tripId) {
    afterNavigation(() => void refreshVisibleLibrary(() => site.readError));
    return;
  }
  if (activeTrip.revision >= revision) return;
  try {
    const saved = await storage.loadTrip(tripId);
    if (saved && saved.revision >= revision) return savedAfterNavigation(saved, panel);
  } catch { /* The write succeeded even when checking it failed. */ }
  afterNavigation(() => {
    if (activeTrip?.tripId === tripId && activeTrip.revision < revision) byId('newer-save').hidden = false;
  });
}

function savedAfterNavigation(saved, completedPanel) {
  afterNavigation(() => {
    if (activeTrip?.tripId !== saved.tripId) {
      void refreshVisibleLibrary(() => site.readError);
      return;
    }
    if (activeTrip.revision >= saved.revision) return;
    // A slow response can race a return to the same trip. Never replace
    // an active editor, draft recovery panel or focused workspace control.
    const choosingDay = document.activeElement.matches('select[name=day]');
    const inPoll = document.activeElement.closest('#group-poll, [aria-controls="group-poll"]');
    if (isEditing(completedPanel) || (!choosingDay && !inPoll && workspace.contains(document.activeElement))) {
      byId('newer-save').hidden = false;
      return;
    }
    if (completedPanel) {
      const index = Number(workspace.querySelector('select[name=day]')?.value ?? 0);
      displaySaved(saved, index);
    } else {
      activeTrip = saved;
      redrawTrip();
      document.querySelector('h1').textContent = saved.title;
      offerDraft(saved);
    }
    if (choosingDay) workspace.querySelector('select[name=day]')?.focus({ preventScroll: true });
    storageStatus(() => site.saved);
  });
}

async function save(next, index = 0, selected = {}, reuseExisting = false) {
  const current = navigation;
  // A later warning can have identical text. Only clear the message
  // that was already visible when this save started.
  const previousError = byId('error').firstChild;
  let trip;
  storageStatus(() => t('Saving…'), true);
  try {
    trip = await storage.saveTrip(next, next.revision || null);
  } catch (error) {
    // A copy can commit before its reply arrives. An unchanged retry may
    // then conflict with that same ID. Definite rejections need no read.
    const status = error?.status;
    if (reuseExisting && next.revision === 0 &&
        (site.mode === 'local' || status === 0 || status === 408 || status === 409 || status >= 500)) {
      let saved;
      try { saved = await storage.loadTrip(next.tripId); }
      catch { /* A missing copy can return 403. Preserve the save error. */ }
      if (saved) {
        site.drafts?.committed(saved.tripId);
        if (current === navigation) {
          display(saved);
          storageStatus(() => site.saved);
        } else savedAfterNavigation(saved);
        return;
      }
    }
    if (current === navigation) storageStatus(() => t('Save failed'));
    else byId('earlier-save').hidden = false;
    throw error;
  }
  // An inline edit can complete during My trips or after another trip opens.
  // The write belongs to its source, but the new view owns focus and status.
  site.drafts?.committed(trip.tripId);
  if (current === navigation) {
    // Preserve the day selected while a Today confirmation was in flight.
    displaySaved(trip, typeof index === 'function' ? index() : index, { previousError });
    storageStatus(() => site.saved);
  } else savedAfterNavigation(trip);
  if (Object.keys(selected).length) {
    try {
      await preferences.setTrip(trip.tripId, selected);
    } catch {
      if (current === navigation) reportError(() => t('Trip saved. Could not copy the selected preferences. Review your trip settings.'));
    }
  }
}

async function downloadTrip(id, kind) {
  try {
    const latest = await storage.loadTrip(id);
    if (!latest) return reportError(() => t('This trip was deleted. Return to My trips.'));
    const report = kind === 'forecast';
    const data = report ? forecastExport(latest, { legs: tripLegs(latest) }) : toBackup(latest);
    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = report ? 'spending-report.json' : 'trip-backup.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch {
    reportError(() => t('Could not export the latest saved trip. Reopen it and try again.'));
  }
}

function reportCopy(failure) {
  afterNavigation(() => {
    if (failure) return reportError(failure);
    storageStatus(() => t('Copy saved. Open My trips to find it.'));
    void refreshVisibleLibrary(() => t('Copy saved. Reload My trips to see it.'));
  });
}

// Keep a live poll and its pinned review through an inline save. A full
// navigation or an explicit reload must mount fresh controls instead.
function displaySaved(trip, index, ordinarySave) {
  if (activeTrip?.tripId !== trip.tripId || !workspace.querySelector('#group-poll:not([hidden])')) {
    return display(trip, index);
  }
  display(trip, index, true);
  byId('newer-save').hidden = true;
  const heading = document.querySelector('h1');
  heading.textContent = trip.title;
  // A poll application restores its own focus and status. A normal
  // inline save may have removed the focused control during the redraw.
  if (ordinarySave) {
    if (ordinarySave.previousError?.isConnected) reportError('');
    if (document.activeElement === document.body || !document.activeElement?.isConnected) {
      heading.focus({ preventScroll: true });
    }
  }
  tabTitle();
  offerDraft(trip);
}

function display(trip, index = 0, redraw = false) {
  // An inline save can finish while the assistant is open. Its actions
  // and pending replies still belong to the opener on this trip.
  const keepSharing = activeTrip?.tripId === trip.tripId
    && (redraw || document.querySelector('dialog.owner-assistant[open]'));
  activeTrip = trip;
  const sharing = keepSharing && workspace.querySelector('.trip-sharing');
  const focused = sharing && sharing.contains(document.activeElement) ? document.activeElement : null;
  showTrip(workspace, trip, index, {
    sharing,
    readTrip: () => activeTrip,
    home: () => home(), save, preferences, wishlist, storage, openTrip, reportCopy, pollApplied,
    pollFailed: () => afterNavigation(() => { byId('earlier-save').hidden = false; }),
    duplicate: async (options, isOpen) => {
      const current = navigation;
      const onSource = () => current === navigation && !workspace.hidden && workspace.dataset.active === trip.tripId;
      let copy;
      try {
        copy = await storage.duplicateTrip(trip, options);
      } catch (error) {
        if (isOpen()) throw error;
        return reportCopy(() => t('Could not confirm the copy. Check My trips before trying again.'));
      }
      if (!onSource() || !isOpen()) return reportCopy();
      display(copy);
      storageStatus(() => site.saved);
    },
    remove: async () => {
      try {
        await storage.deleteTrip(trip.tripId, trip.revision);
      } catch (cause) {
        if (cause.code !== 'TRASH_SIZE' || !site.confirmOversizedDeletion) throw cause;
        return site.confirmOversizedDeletion(trip, async () => {
          await storage.deleteTrip(trip.tripId, trip.revision, true);
          await home();
        });
      }
      await home();
      // Hosted deletion already moved these records atomically. A second
      // write could erase settings restored from another window.
      if (site.mode === 'cloud') return;
      try {
        await preferences.deleteTrip(trip.tripId);
        clearOperators(trip.tripId);
        clearWeather(trip.tripId);
      } catch {
        reportError(() => t('Trip deleted. Some local settings could not be removed.'));
      }
    },
    download: kind => downloadTrip(trip.tripId, kind),
  });
  if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
  if (redraw) return;
  byId('newer-save').hidden = true;
  navigate(trip.title, true);
  tabTitle();
  site.setTrip?.(trip.tripId);
  offerDraft(trip);
  if (workspace.dataset.active !== trip.tripId) window.scrollTo(0, 0);
  workspace.dataset.active = trip.tripId;
}

function offerDraft(trip) {
  // The picker also changes days without calling display. Read it when
  // resolving a conflict, including after a delayed foreground request.
  const currentDay = () => Number(workspace.querySelector('.picker select')?.value ?? 0);
  site.drafts?.offer({ trip, save, display, preferences, currentDay, storageStatus });
}

let latestPreview = 0;
async function preview(load) {
  const current = ++latestPreview, view = navigation;
  const active = () => current === latestPreview && view === navigation && !library.hidden;
  reportError('');
  try {
    const template = await load();
    // A fast file read can finish before the return to My trips settles.
    // Wait for that navigation, then discard any superseded selection.
    if (arriving) await new Promise(resolve => afterNavigation(resolve));
    if (active()) showPreview(template, save);
  } catch {
    if (arriving) await new Promise(resolve => afterNavigation(resolve));
    if (active()) reportError(() => t('Could not open this template. Check the format, file size and public labels.'));
  }
}

try {
  start(document.documentElement.dataset);
} catch {
  reportError(() => t('Unsupported configuration. Open a supported build of Travel Planner.'));
}
