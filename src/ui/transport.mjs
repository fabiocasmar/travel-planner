import { feedback, t } from '../i18n/language.mjs';
import { tripAlert } from './controls.mjs';
import { site } from './site.mjs';
import { directions, modes, normalizeMode, publicOperator } from '../domain/transport.mjs';

const scope = location.protocol === 'file:' ? location.pathname : location.origin;
const prefix = tripId => 'travel-planner:operators:v1:' + scope + ':' + tripId + ':';

export const operatorKey = (tripId, city, mode) => prefix(tripId) + JSON.stringify([city, mode]);

function operatorAddress(tripId, city, mode) {
  if (!site.readPrivate) return localStorage.getItem(operatorKey(tripId, city, mode));
  const rows = site.readPrivate('operators-' + tripId, []);
  return rows.find(row => row.city === city && row.mode === mode)?.address;
}

export function servicesFor(tripId, city, mode) {
  if (!city || !['train', 'ferry', 'cable-car'].includes(mode)) return {};
  try {
    return { [city]: { [mode]: operatorAddress(tripId, city, mode) } };
  } catch {
    return {};
  }
}

export function clearOperators(tripId) {
  if (site.readPrivate) return;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix(tripId))) localStorage.removeItem(key);
  }
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

// Keep the visible label at the start of the accessible name. A screen
// reader's list of links needs to distinguish otherwise identical legs.
export function labelLeg(link, origin, destination) {
  link.setAttribute('aria-label', link.textContent + t(' from ') + origin.trim() + t(' to ') + destination.trim());
}

function operatorSettings({ trip, visitId, city, label, address, save }) {
  const details = element('details');
  details.id = 'trip-operator-' + visitId;
  const input = element('input');
  input.type = 'url';
  input.placeholder = 'https://';
  input.defaultValue = address;
  input.setAttribute('aria-label', t('Operator URL for ') + city);
  const error = tripAlert(trip, 'operator-' + visitId, 'small');
  const saveButton = element('button', t('Save link'));
  const remove = element('button', t('Remove link'));
  remove.hidden = !address;
  for (const button of [saveButton, remove]) {
    button.type = 'button';
    button.className = 'secondary';
    button.onclick = async () => {
      saveButton.disabled = remove.disabled = true;
      try {
        const failure = await save(button === remove ? null : input.value.trim());
        if (failure) error.show(failure);
        else error.node.hidden = true;
      } finally { saveButton.disabled = remove.disabled = false; }
    };
  }
  details.append(element('summary', label + t(' operator · ') + city),
    element('small', site.savePrivate
      ? t('Use a public HTTPS page without query or fragment. Saved privately for this trip.')
      : t('Use a trusted public HTTPS page. Saved only for this trip on this device.')),
    input, saveButton, remove, error.node);
  return details;
}

export function renderDirections(visit, previous, trip, changeMode) {
  const leg = element('div');
  leg.className = 'leg';
  const select = element('select');
  select.setAttribute('aria-label', t('Travel mode to ') + visit.name);
  let mode = normalizeMode(visit.mode);
  select.add(new Option(t('Choose travel mode'), ''));
  if (mode && !modes.some(item => item.id === mode)) select.add(new Option(mode, mode));
  for (const { id, label } of modes) select.add(new Option(t(label), id));
  select.value = mode;

  const output = element('div');
  output.setAttribute('aria-live', 'polite');
  const city = visit.city?.trim();
  const origin = previous?.location?.trim();
  const destination = visit.location?.trim();
  const modeError = tripAlert(trip, 'mode-' + visit.visitId);
  leg.append(select, output, modeError.node);

  let currentKey;
  leg.addEventListener('operatorchange', event => {
    if (event.detail === currentKey) refresh();
  });

  function refresh() {
    currentKey = null;
    output.replaceChildren();
    if (!mode) return;
    const local = ['train', 'ferry', 'cable-car'].includes(mode);
    const key = local && city && origin && destination && trip.tripId
      ? operatorKey(trip.tripId, city, mode) : null;
    currentKey = key;
    const route = address => directions({
      mode, origin, destination, city, services: { [city]: { [mode]: address } },
    });

    let address = '';
    if (key) {
      try {
        address = operatorAddress(trip.tripId, city, mode) ?? '';
      } catch {
        output.append(element('p', t('Local operator settings are unavailable on this device.')));
        return;
      }
    }
    const { label, url, warning } = route(address);
    if (url) {
      const link = element('a', t(label) + (local ? t(' operator') : t(' directions')));
      labelLeg(link, origin, destination);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      output.append(link);
      if (local) output.append(element('small', ' · ' + new URL(url).hostname));
    }
    if (warning) output.append(element('p', t(warning)));
    if (!key) return;

    output.append(operatorSettings({
      trip, visitId: visit.visitId, city, label: t(label), address,
      async save(value) {
        if (value !== null && !route(value).url) return () => t('Enter a public HTTPS link without credentials.');
        try {
          if (site.savePrivate) {
            const name = 'operators-' + trip.tripId;
            const rows = site.readPrivate(name, []).filter(row => row.city !== city || row.mode !== mode);
            if (value !== null) {
              const address = publicOperator(value);
              if (!address) return () => t('Enter a public HTTPS page without a query or fragment.');
              rows.push({ city, mode, address });
            }
            await site.savePrivate(name, rows);
          } else if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch (error) {
          return () => site.savePrivate ? feedback(error.message) : t('Could not update this operator on this device.');
        }
        // Keep repeat legs in the same view in sync without changing the itinerary.
        for (const row of document.querySelectorAll('.leg')) {
          row.dispatchEvent(new CustomEvent('operatorchange', { detail: key }));
        }
        return '';
      },
    }));
  }

  select.onchange = async () => {
    select.disabled = true;
    try {
      await changeMode(select.value);
      modeError.node.hidden = true;
      mode = select.value;
      refresh();
    } catch {
      select.value = mode;
      modeError.show(() => t('Could not save this travel mode. Reopen the trip and try again.'));
    } finally {
      select.disabled = false;
    }
  };
  refresh();
  return leg;
}
