import { feedback, t } from '../i18n/language.mjs';
import { preferenceLabels, selectPreferences } from '../domain/preferences.mjs';
import { validateId } from '../domain/validation.mjs';
import { createPreferenceStorage } from '../storage/preferences.mjs';

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(text, onClick) {
  const node = element('button', text, 'secondary');
  node.type = 'button';
  node.onclick = onClick;
  return node;
}

function choice(input, text) {
  const label = element('label', '', 'choice wide');
  input.type = 'checkbox';
  label.append(input, element('span', text));
  return label;
}

// Preview controls have no form names. Only the checked fields leave this closure.
function selection(container, store, copy) {
  const empty = () => ({});
  container.replaceChildren();
  let profile;
  try {
    profile = store.getProfile();
  } catch {
    container.append(element('p', t('Profile unavailable. You can continue without it.')));
    return empty;
  }
  if (!Object.keys(profile).length) return empty;

  const details = element('details');
  const summary = element('summary', t('Choose profile fields'));
  const inputs = new Map();
  const checked = () => [...inputs.keys()].filter(key => inputs.get(key).checked);
  details.append(summary);
  details.ontoggle = () => {
    if (!details.open || inputs.size) return;
    details.append(element('p', t('Only checked fields will be copied to this trip.')));
    for (const [key, value] of Object.entries(profile)) {
      const input = element('input');
      inputs.set(key, input);
      details.append(choice(input, t(preferenceLabels[key]) + ' · ' + (value === true ? t('Yes') : value)));
    }
    if (copy) {
      details.append(button(t('Copy selected fields'), () => {
        copy(selectPreferences(profile, checked()));
        for (const input of inputs.values()) input.checked = false;
        details.open = false;
        summary.focus();
      }));
    } else {
      details.onchange = () => {
        const count = checked().length;
        summary.textContent = t('Choose profile fields') + (count ? t(' ({0} selected)', count) : '');
      };
    }
  };
  container.append(details);
  return () => selectPreferences(profile, checked());
}

function editor(store, tripId) {
  const editingProfile = tripId === undefined;
  const title = editingProfile ? t('Traveler profile') : t('Trip preferences');
  const dialog = element('dialog');
  dialog.setAttribute('aria-label', title);
  const form = element('form');
  form.autocomplete = 'off';
  const error = element('p');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const report = message => {
    error.textContent = message;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  };
  const controls = {};
  const fields = element('div', '', 'fields');
  for (const [key, label] of Object.entries(preferenceLabels)) {
    const input = element('input');
    controls[key] = input;
    input.name = key;
    if (key === 'familySuggestions') {
      fields.append(choice(input, t(label)));
      continue;
    }
    const wrapper = element('label', t(label));
    input.maxLength = 500;
    if (key === 'homeCurrency') input.placeholder = t('Three-letter code');
    if (key === 'typicalBudget') input.placeholder = t('Usual range and period');
    if (key === 'cashAvailabilityDates') {
      wrapper.className = 'wide';
      input.placeholder = t('YYYY-MM-DD, YYYY-MM-DD');
    }
    wrapper.append(input);
    fields.append(wrapper);
  }
  function fill(values) {
    for (const [key, value] of Object.entries(values)) {
      if (key === 'familySuggestions') controls[key].checked = value;
      else controls[key].value = value;
    }
  }

  form.append(element('h2', title), element('p', editingProfile
    ? (store.hosted ? t('Private to your cloud account. Changes leave existing trips untouched.')
      : t('Optional and local to this device. Changes leave existing trips untouched.'))
    : t('These settings apply only to this trip. They stay out of backups.')));
  if (!editingProfile) {
    const chooser = element('div');
    selection(chooser, store, fill);
    form.append(chooser);
  }
  const actions = element('div', '', 'actions');
  const save = element('button', editingProfile ? t('Save profile') : t('Save preferences'));
  save.type = 'submit';
  actions.append(save, button(t('Cancel'), () => dialog.close()));

  let hasData = false;
  try {
    const values = editingProfile ? store.getProfile() : store.getTrip(tripId);
    fill(values);
    hasData = Object.keys(values).length > 0;
  } catch {
    hasData = true;
    report(t('Local preferences could not be read. Delete the stored data to reset them.'));
    save.disabled = true;
  }
  if (hasData) {
    const label = editingProfile ? t('Delete profile') : t('Delete trip preferences');
    actions.append(button(label, async () => {
      if (!confirm(t('{0}? Copies on other trips will stay unchanged.', label))) return;
      try {
        if (editingProfile) await store.deleteProfile();
        else await store.deleteTrip(tripId);
        dialog.close();
      } catch (error) {
        if (store.hosted) return report(feedback(error.message));
        report(t('Could not delete local preferences. Check browser storage access.'));
      }
    }));
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    values.familySuggestions = controls.familySuggestions.checked;
    try {
      if (editingProfile) await store.setProfile(values);
      else await store.setTrip(tripId, values);
      dialog.close();
    } catch (cause) {
      report(store.hosted || cause instanceof TypeError ? feedback(cause.message) : t('Could not save preferences. Check browser storage access.'));
    }
  };
  form.append(fields, error, actions);
  dialog.append(form);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

export function createPreferences() {
  const store = createPreferenceStorage();
  return {
    editProfile: () => editor(store),
    setupSelection: container => selection(container, store),
    editTrip: tripId => editor(store, validateId(tripId)),
    getTrip: store.getTrip,
    setTrip: store.setTrip,
    deleteTrip: store.deleteTrip,
  };
}
