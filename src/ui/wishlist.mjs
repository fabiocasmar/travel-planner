import { calendarDate, feedback, t } from '../i18n/language.mjs';
import { addPlaceToTrip, createPlace, duplicateOf, publicPlace, savePlace } from '../domain/wishlist.mjs';
import { createWishlistStorage } from '../storage/wishlist.mjs';
import { button, editor, el, field, select } from './controls.mjs';

function popup(title) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', title);
  const header = el('div', null, 'row');
  header.append(el('h2', title), button(t('Close'), () => dialog.close(), 'quiet'));
  dialog.append(header);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  return dialog;
}

function askDuplicate(match) {
  return new Promise(resolve => {
    const dialog = popup(t('Possible duplicate'));
    const choices = el('div', null, 'actions tools');
    const choose = decision => {
      resolve(decision);
      dialog.close();
    };
    choices.append(button(t('Keep separate'), () => choose('separate')),
      button(t('Merge places'), () => choose('merge'), ''));
    dialog.append(el('p', [match.name, match.city].filter(Boolean).join(' · ')),
      el('p', t('Merging keeps both private notes and tags, and keeps the existing name and public link.')), choices);
    dialog.addEventListener('close', () => resolve(null));
    dialog.showModal();
  });
}

function editPlace(store, initial = {}, editing = false, refresh) {
  const notes = el('label', t('Private note'), 'wide');
  const textarea = el('textarea');
  Object.assign(textarea, { name: 'privateNote', rows: 3, maxLength: 4000, value: initial.privateNote ?? '' });
  notes.append(textarea);
  editor(editing ? t('Edit place') : t('Add place'), t('Save place'), [
    field(t('Place name'), 'name', initial.name, { required: true, maxLength: 200 }),
    field(t('City'), 'city', initial.city, { maxLength: 150 }),
    field(t('Public link'), 'link', initial.link, { type: 'url', maxLength: 2048, placeholder: 'https://' }),
    field(t('Tags'), 'tags', initial.tags?.join(', '), { placeholder: t('Separate with commas') }),
    notes, el('p', t('Only the name and city can be shared. Links stay here without queries or fragments.'), 'wide'),
  ], async data => {
    const candidate = createPlace({ ...data, placeId: initial.placeId,
      tags: data.tags.split(',').map(tag => tag.trim()).filter(Boolean) });
    const items = store.list();
    if (editing && !items.some(item => JSON.stringify(item) === JSON.stringify(initial))) {
      throw new Error(t('This place changed. Reopen your wishlist to review it.'));
    }
    const match = duplicateOf(editing ? items.filter(item => item.placeId !== initial.placeId) : items, candidate);
    const decision = match ? await askDuplicate(match) : null;
    if (match && !decision) throw new Error(t('No changes saved.'));
    await store.replace(items, savePlace(items, candidate, { editing, decision }));
    refresh?.();
  });
}

function sharePreview(item) {
  const dialog = popup(t('Share preview'));
  try {
    const { name, city } = publicPlace(item);
    dialog.append(el('p', t('Copy the text below to share. The planner sends nothing automatically.')),
      el('p', [name, city].filter(Boolean).join(' · '), 'panel'));
  } catch (error) {
    dialog.append(el('p', feedback(error.message), 'error'));
  }
  dialog.showModal();
}

async function chooseTrip(item, storage, save, close) {
  const trips = (await storage.listTrips()).filter(trip => !trip.planning?.archived);
  if (!trips.length) throw new Error(t('Create a trip or save an idea first.'));
  const targets = trips.map(trip => [
    trip.tripId, [trip.title, calendarDate(trip.startDate) || t('Idea')].join(' · '),
  ]);
  const tripField = select(t('Trip'), 'tripId', [['', t('Choose a trip')], ...targets]);
  const dayField = select(t('Day'), 'dayId', []);
  const picker = tripField.querySelector('select');
  const days = dayField.querySelector('select');
  picker.required = true;
  days.disabled = true;
  picker.onchange = () => {
    const target = trips.find(trip => trip.tripId === picker.value);
    days.replaceChildren();
    days.disabled = !target;
    if (!target) return;
    if (!target.days.length) days.add(new Option(t('Create Day 1'), ''));
    for (const day of target.days) {
      days.add(new Option([t('Day ') + (day.offset + 1), calendarDate(day.date)].filter(Boolean).join(' · '), day.dayId));
    }
  };
  editor(t('Choose a trip'), t('Add activity'), [
    el('p', t('Add ') + item.name + t(' as a new activity. Your wishlist stays unchanged.'), 'wide'),
    tripField, dayField,
  ], async ({ tripId, dayId }) => {
    const selected = trips.find(trip => trip.tripId === tripId);
    const current = await storage.loadTrip(tripId);
    if (!current || current.revision !== selected?.revision) {
      throw new Error(t('Trip changed. Reopen the trip picker to choose a day.'));
    }
    const next = addPlaceToTrip(current, dayId || null, item);
    await save(next, dayId ? next.days.findIndex(day => day.dayId === dayId) : 0);
    close();
  });
}

export function createWishlist({ storage, save }) {
  const store = createWishlistStorage();
  function open() {
    const dialog = popup(t('Wishlist'));
    const content = el('div');
    const alert = el('p', null, 'error');
    alert.role = 'alert';
    alert.hidden = true;
    const report = error => {
      alert.textContent = feedback(error.message);
      alert.hidden = false;
    };
    const add = button(t('Add place'), () => editPlace(store, {}, false, refresh), '');
    const clear = button(t('Clear wishlist'), () => editor(t('Clear wishlist?'), t('Confirm clearing'), [
      el('p', store.hosted ? t('This removes all saved places and private notes from your cloud wishlist. Trips stay unchanged.')
        : t('This removes all saved places and private notes on this device. Trips stay unchanged.'), 'wide'),
    ], async () => {
      await store.clear();
      refresh();
    }), 'quiet danger');

    function refresh() {
      alert.hidden = true;
      content.replaceChildren();
      let items;
      try {
        items = store.list();
      } catch (error) {
        report(error);
        return;
      }
      clear.hidden = !items.length;
      if (!items.length) content.append(el('p', t('Save a place now and choose a trip later.')));
      const destinations = new Map();
      for (const place of items) {
        const key = place.city.toLowerCase();
        if (!destinations.has(key)) destinations.set(key, []);
        destinations.get(key).push(place);
      }
      for (const group of destinations.values()) {
        content.append(el('h3', group[0].city || t('No destination yet')));
        for (const place of group) {
          const details = el('details');
          details.append(el('summary', place.name));
          if (place.tags.length) details.append(el('p', place.tags.join(' · ')));
          if (place.link) details.append(el('p', place.link));
          if (place.privateNote) details.append(el('p', place.privateNote, 'notes'));
          const actions = el('div', null, 'actions tools');
          actions.append(
            button(t('Add to trip'), () => chooseTrip(place, storage, save, () => dialog.close()).catch(report)),
            button(t('Edit'), () => editPlace(store, place, true, refresh), 'quiet'),
            button(t('Share preview'), () => sharePreview(place), 'quiet'),
            button(t('Remove'), () => editor(t('Remove place?'), t('Remove place'), [
              el('p', t('Remove ') + place.name + t(' and its private note from the wishlist? Trips stay unchanged.'), 'wide'),
            ], async () => {
              await store.replace(items, items.filter(item => item.placeId !== place.placeId));
              refresh();
            }), 'quiet danger'),
          );
          details.append(actions);
          content.append(details);
        }
      }
    }

    const tools = el('div', null, 'actions tools');
    tools.append(add, clear);
    dialog.append(el('p', store.hosted ? t('Private to your cloud account. Guests cannot see these places.')
      : t('Private to this browser. Saved separately from trip backups.')), tools, alert, content);
    refresh();
    dialog.showModal();
  }
  return {
    open,
    saveVisit: ({ placeId, name, city }) => editPlace(store, { placeId, name, city }),
  };
}
