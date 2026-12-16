import { disconnectChat } from './ui/mcp.mjs';
import { forecastExport } from './domain/forecast.mjs';
import { tripLegs } from './domain/routes.mjs';
import { clearWeather } from './storage/weather.mjs';
import { createWishlist } from './ui/wishlist.mjs';
import { requireFields } from './domain/validation.mjs';
import { fromBackup, toBackup } from './domain/trips.mjs';
import { createTripStorage } from './storage/trips.mjs';
import { loadExample, readTemplate } from './integrations/templates.mjs';
import { showTrips, showPreview, reportError } from './ui/views.mjs';
import { clearOperators } from './ui/transport.mjs';
import { createPreferences } from './ui/preferences.mjs';
import { showTrip, tripForm } from './ui/trips.mjs';

const byId = id => document.getElementById(id);
const storage = createTripStorage();
const preferences = createPreferences();
const wishlist = createWishlist({ storage, save });
const workspace = byId('workspace');
const library = byId('library');

function start(config) {
  requireFields(config, ['version', 'storage', 'example']);
  if (config.version !== '1' || config.storage !== 'local' || !['true', 'false'].includes(config.example)) {
    throw new TypeError('Unsupported configuration.');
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
      reportError('Restore failed. Check the backup version and contents. An existing trip cannot be overwritten.');
    }
  };
  home();
}

let statusTimer;
function storageStatus(message = '') {
  clearTimeout(statusTimer);
  const status = byId('storage-status');
  status.textContent = message;
  if (message && message !== 'Saving…') statusTimer = setTimeout(() => storageStatus(), 4000);
}

function navigate(title, inTrip) {
  storageStatus();
  reportError('');
  const heading = document.querySelector('h1');
  heading.textContent = title;
  library.hidden = inTrip;
  workspace.hidden = !inTrip;
  heading.focus({ preventScroll: true });
}

async function home() {
  disconnectChat();
  try {
    const trips = await storage.listTrips();
    showTrips(trips, {
      onFile: file => preview(() => readTemplate(file)),
      onExample: document.documentElement.dataset.example === 'true' ? () => preview(loadExample) : null,
      onOpen: openTrip,
    });
    workspace.replaceChildren();
    navigate('My trips', false);
    delete workspace.dataset.active;
    window.scrollTo(0, 0);
  } catch {
    reportError('Could not read local storage. Allow browser storage and reload to try again.');
  }
}

async function openTrip(id) {
  try {
    const trip = await storage.loadTrip(id);
    if (!trip) return home();
    display(trip);
  } catch {
    reportError('Could not open this trip. Reload to try again.');
  }
}

async function save(next, index = 0, selected = {}, reuseExisting = false) {
  let trip;
  storageStatus('Saving…');
  try {
    trip = await storage.saveTrip(next, next.revision || null);
  } catch (error) {
    storageStatus('Save failed');
    if (!reuseExisting || next.revision !== 0) throw error;
    const saved = await storage.loadTrip(next.tripId);
    if (!saved) throw error;
    return display(saved);
  }
  display(trip, index);
  // saveTrip resolves on IndexedDB transaction completion, never on put success.
  storageStatus('Saved locally');
  if (Object.keys(selected).length) {
    try {
      preferences.setTrip(trip.tripId, selected);
    } catch {
      reportError('Trip saved. Could not copy the selected preferences. Check local storage settings.');
    }
  }
}

async function downloadTrip(id, kind) {
  try {
    const latest = await storage.loadTrip(id);
    if (!latest) return reportError('This trip was deleted. Return to My trips.');
    const report = kind === 'forecast';
    const data = report ? forecastExport(latest, { legs: tripLegs(latest) }) : toBackup(latest);
    const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = report ? 'spending-report.json' : 'trip-backup.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch {
    reportError('Could not export the latest saved trip. Reopen it and try again.');
  }
}

function display(trip, index = 0) {
  showTrip(workspace, trip, index, {
    home, save, preferences, wishlist, storage, openTrip,
    remove: async () => {
      await storage.deleteTrip(trip.tripId, trip.revision);
      await home();
      try {
        preferences.deleteTrip(trip.tripId);
        clearOperators(trip.tripId);
        clearWeather(trip.tripId);
      } catch {
        reportError('Trip deleted. Some local settings could not be removed.');
      }
    },
    download: kind => downloadTrip(trip.tripId, kind),
  });
  navigate(trip.title, true);
  if (workspace.dataset.active !== trip.tripId) window.scrollTo(0, 0);
  workspace.dataset.active = trip.tripId;
}

async function preview(load) {
  reportError('');
  try {
    showPreview(await load(), save);
  } catch {
    reportError('Could not open this template. Choose a priced example or a saved places template.');
  }
}

try {
  start(document.documentElement.dataset);
} catch {
  reportError('Unsupported configuration. Open a supported local build of Travel Planner.');
}
