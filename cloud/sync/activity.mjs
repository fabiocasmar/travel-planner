import { bindText, locale, t, watchValues } from './i18n/language.mjs';

// A page contains fixed labels and historical positions. Keep it in this
// panel only and discard late responses when a panel is closed or replaced.
const topics = { all: 'All changes', itinerary: 'Itinerary', spending: 'Spending',
  reservations: 'Reservations', private: 'Private changes' };
const roles = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
const items = { trip: 'Trip', visit: 'Stop', payment: 'Payment', reservationRecord: 'Reservation',
  estimate: 'Stop estimate', visitRecord: 'Visit record', settlement: 'Settlement',
  details: 'Private details', access: 'Guest access' };
const actions = { created: 'Created', shared: 'Shared', restored: 'Restored', added: 'Added',
  removed: 'Removed', edited: 'Edited', moved: 'Moved', completed: 'Completed', reversed: 'Reversed',
  approved: 'Approved', undone: 'Undone', rescheduled: 'Rescheduled', invited: 'Invited', joined: 'Joined',
  revoked: 'Revoked', linked: 'Linked traveler', unlinked: 'Unlinked traveler' };

function el(tag, text) {
  const node = document.createElement(tag);
  if (text != null) bindText(node, typeof text === 'function' ? text : () => t(text));
  return node;
}

function button(label, click) {
  const node = el('button', label);
  node.type = 'button';
  node.onclick = click;
  return node;
}

function entry({ revision, author, at, changes }) {
  const row = el('li');
  const date = new Date(at);
  const time = el('time', () => date.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }));
  time.dateTime = date.toISOString();
  row.append(el('strong', () => revision === null ? t('Access · {0}', t(roles[author]))
    : t('Revision {0} · {1}', revision, t(roles[author]))), time);
  for (const { item, operation, number, day, count } of changes) {
    if (item === 'history') {
      row.append(el('small', 'Some earlier changes could not be read.'));
      continue;
    }
    row.append(el('div', () => {
      const target = number ? t(items[item] + ' {0}', number) : t(items[item]);
      const pending = ['visit', 'estimate', 'visitRecord'].includes(item);
      const position = day ? t('Day {0} · {1}', day, target) : pending ? t('Pending · {0}', target) : target;
      const summary = count ? t('{0} and {1} more', position, count - 1) : position;
      return t(actions[operation]) + ' · ' + summary;
    }));
  }
  return row;
}

export function mountActivity(container, request) {
  const panel = el('section');
  panel.className = 'trip-history';
  panel.id = 'trip-history';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'trip-history-title');
  const refreshValues = watchValues(panel);
  const toggle = button('Change history', () => {
    if (panel.hidden) {
      toggle.setAttribute('aria-expanded', 'true');
      panel.hidden = false;
      void load('all');
    } else {
      generation++;
      toggle.setAttribute('aria-expanded', 'false');
      panel.hidden = true;
      panel.replaceChildren();
      refreshValues();
    }
  });
  toggle.setAttribute('aria-controls', panel.id);
  toggle.setAttribute('aria-expanded', 'false');
  container.append(toggle, panel);

  let generation = 0;
  async function load(topic, before = null) {
    const sequence = ++generation;
    const active = () => sequence === generation && panel.isConnected;
    const status = el('p', 'Loading changes…');
    status.role = 'status';
    const title = el('h2', 'Trip history');
    title.id = 'trip-history-title';
    panel.replaceChildren(title, status);
    refreshValues();
    try {
      const page = await request({ topic, before });
      if (!active()) return;
      const filter = el('label', 'Filter changes');
      const select = el('select');
      for (const name of page.topics) {
        select.add(bindText(new Option('', name), () => t(topics[name])));
      }
      select.value = topic;
      select.onchange = () => load(select.value);
      filter.append(select);
      const list = el('ol');
      for (const item of page.entries) list.append(entry(item));
      const latest = button('Latest changes', () => load(topic));
      const controls = el('div');
      controls.className = 'line';
      controls.append(latest);
      if (page.next) controls.append(button('Older changes', () => load(topic, page.next)));
      bindText(status, () => page.entries.length
        ? t('Newest first. Positions refer to the time of each change. Each filter shows up to 50 entries. Older details can expire separately.')
        : t('No changes to show for this filter.'));
      panel.append(filter, list, controls);
      refreshValues();
      // A delayed response must not move focus out of another form.
      if (document.activeElement === toggle || document.activeElement === document.body) select.focus();
    } catch {
      if (!active()) return;
      bindText(status, () => t('History unavailable. Reload the latest changes.'));
      panel.append(button('Latest changes', () => load(topic)));
    }
  }
}
