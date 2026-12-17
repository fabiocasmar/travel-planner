import { addPlaceToTrip, createPlace, duplicateOf, publicPlace, savePlace } from '../domain/wishlist.mjs';
import { createWishlistStorage } from '../storage/wishlist.mjs';
import { button, editor, el, field, select } from './controls.mjs';

function popup(title) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', title);
  const header = el('div', null, 'row');
  header.append(el('h2', title), button('Close', () => dialog.close(), 'quiet'));
  dialog.append(header);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  return dialog;
}

function askDuplicate(match) {
  return new Promise(resolve => {
    const dialog = popup('Possible duplicate');
    const choices = el('div', null, 'actions tools');
    const choose = decision => {
      resolve(decision);
      dialog.close();
    };
    choices.append(button('Keep separate', () => choose('separate')),
      button('Merge places', () => choose('merge'), ''));
    dialog.append(el('p', [match.name, match.city].filter(Boolean).join(' · ')),
      el('p', 'Merging keeps both private notes and tags, and keeps the existing name and public link.'), choices);
    dialog.addEventListener('close', () => resolve(null));
    dialog.showModal();
  });
}

function editPlace(store, initial = {}, editing = false, refresh) {
  const notes = el('label', 'Private note', 'wide');
  const textarea = el('textarea');
  Object.assign(textarea, { name: 'privateNote', rows: 3, maxLength: 4000, value: initial.privateNote ?? '' });
  notes.append(textarea);
  editor(editing ? 'Edit place' : 'Add place', 'Save place', [
    field('Place name', 'name', initial.name, { required: true, maxLength: 200 }),
    field('City', 'city', initial.city, { maxLength: 150 }),
    field('Public link', 'link', initial.link, { type: 'url', maxLength: 2048, placeholder: 'https://' }),
    field('Tags', 'tags', initial.tags?.join(', '), { placeholder: 'Separate with commas' }),
    notes, el('p', 'Only the name and city can be shared. Links stay here without queries or fragments.', 'wide'),
  ], async data => {
    const candidate = createPlace({ ...data, placeId: initial.placeId,
      tags: data.tags.split(',').map(tag => tag.trim()).filter(Boolean) });
    const items = store.list();
    if (editing && !items.some(item => JSON.stringify(item) === JSON.stringify(initial))) {
      throw new Error('This place changed. Reopen your wishlist to review it.');
    }
    const match = duplicateOf(editing ? items.filter(item => item.placeId !== initial.placeId) : items, candidate);
    const decision = match ? await askDuplicate(match) : null;
    if (match && !decision) throw new Error('No changes saved.');
    await store.replace(items, savePlace(items, candidate, { editing, decision }));
    refresh?.();
  });
}

function sharePreview(item) {
  const dialog = popup('Share preview');
  try {
    const { name, city } = publicPlace(item);
    dialog.append(el('p', 'Copy the text below to share. The planner sends nothing automatically.'),
      el('p', [name, city].filter(Boolean).join(' · '), 'panel'));
  } catch (error) {
    dialog.append(el('p', error.message, 'error'));
  }
  dialog.showModal();
}

async function chooseTrip(item, storage, save, close) {
  const trips = (await storage.listTrips()).filter(trip => !trip.planning?.archived);
  if (!trips.length) throw new Error('Create a trip or save an idea first.');
  const targets = trips.map(trip => [
    trip.tripId, [trip.title, trip.startDate || 'Idea'].join(' · '),
  ]);
  const tripField = select('Trip', 'tripId', [['', 'Choose a trip'], ...targets]);
  const dayField = select('Day', 'dayId', []);
  const picker = tripField.querySelector('select');
  const days = dayField.querySelector('select');
  picker.required = true;
  days.disabled = true;
  picker.onchange = () => {
    const target = trips.find(trip => trip.tripId === picker.value);
    days.replaceChildren();
    days.disabled = !target;
    if (!target) return;
    if (!target.days.length) days.add(new Option('Create Day 1', ''));
    for (const day of target.days) {
      days.add(new Option(['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · '), day.dayId));
    }
  };
  editor('Choose a trip', 'Add activity', [
    el('p', 'Add ' + item.name + ' as a new activity. Your wishlist stays unchanged.', 'wide'),
    tripField, dayField,
  ], async ({ tripId, dayId }) => {
    const selected = trips.find(trip => trip.tripId === tripId);
    const current = await storage.loadTrip(tripId);
    if (!current || current.revision !== selected?.revision) {
      throw new Error('Trip changed. Reopen the trip picker to choose a day.');
    }
    const next = addPlaceToTrip(current, dayId || null, item);
    await save(next, dayId ? next.days.findIndex(day => day.dayId === dayId) : 0);
    close();
  });
}

export function createWishlist({ storage, save }) {
  const store = createWishlistStorage();
  function open() {
    const dialog = popup('Wishlist');
    const content = el('div');
    const alert = el('p', null, 'error');
    alert.role = 'alert';
    alert.hidden = true;
    const report = error => {
      alert.textContent = error.message;
      alert.hidden = false;
    };
    const add = button('Add place', () => editPlace(store, {}, false, refresh), '');
    const clear = button('Clear wishlist', () => editor('Clear wishlist?', 'Confirm clearing', [
      el('p', store.hosted ? 'This removes all saved places and private notes from your cloud wishlist. Trips stay unchanged.'
        : 'This removes all saved places and private notes on this device. Trips stay unchanged.', 'wide'),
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
      if (!items.length) content.append(el('p', 'Save a place now and choose a trip later.'));
      const destinations = new Map();
      for (const place of items) {
        const key = place.city.toLowerCase();
        if (!destinations.has(key)) destinations.set(key, []);
        destinations.get(key).push(place);
      }
      for (const group of destinations.values()) {
        content.append(el('h3', group[0].city || 'No destination yet'));
        for (const place of group) {
          const details = el('details');
          details.append(el('summary', place.name));
          if (place.tags.length) details.append(el('p', place.tags.join(' · ')));
          if (place.link) details.append(el('p', place.link));
          if (place.privateNote) details.append(el('p', place.privateNote, 'notes'));
          const actions = el('div', null, 'actions tools');
          actions.append(
            button('Add to trip', () => chooseTrip(place, storage, save, () => dialog.close()).catch(report)),
            button('Edit', () => editPlace(store, place, true, refresh), 'quiet'),
            button('Share preview', () => sharePreview(place), 'quiet'),
            button('Remove', () => editor('Remove place?', 'Remove place', [
              el('p', 'Remove ' + place.name + ' and its private note from the wishlist? Trips stay unchanged.', 'wide'),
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
    dialog.append(el('p', store.hosted ? 'Private to your cloud account. Guests cannot see these places.'
      : 'Private to this browser. Saved separately from trip backups.'), tools, alert, content);
    refresh();
    dialog.showModal();
  }
  return {
    open,
    saveVisit: ({ placeId, name, city }) => editPlace(store, { placeId, name, city }),
  };
}
