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
  if (text != null) node.textContent = text;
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
  const time = el('time', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
  time.dateTime = date.toISOString();
  const label = revision === null ? 'Access' : 'Revision ' + revision;
  row.append(el('strong', label + ' · ' + roles[author]), time);
  for (const { item, operation, number, day, count } of changes) {
    if (item === 'history') {
      row.append(el('small', 'Some earlier changes could not be read.'));
      continue;
    }
    const target = items[item] + (number ? ' ' + number : '');
    const pending = ['visit', 'estimate', 'visitRecord'].includes(item);
    const position = day ? 'Day ' + day + ' · ' + target : pending ? 'Pending · ' + target : target;
    const summary = count ? position + ' and ' + (count - 1) + ' more' : position;
    row.append(el('div', actions[operation] + ' · ' + summary));
  }
  return row;
}

export function mountActivity(container, request) {
  const panel = el('section');
  panel.className = 'trip-history';
  panel.id = 'trip-history';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Trip history');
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
    panel.replaceChildren(el('h2', 'Trip history'), status);
    try {
      const page = await request({ topic, before });
      if (!active()) return;
      const filter = el('label', 'Filter changes');
      const select = el('select');
      for (const name of page.topics) select.add(new Option(topics[name], name));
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
      status.textContent = page.entries.length
        ? 'Newest first. Positions refer to the time of each change. Up to 50 changes are kept per trip.'
        : 'No changes to show for this filter.';
      panel.append(filter, list, controls);
      // A delayed response must not move focus out of another form.
      if (document.activeElement === toggle || document.activeElement === document.body) select.focus();
    } catch {
      if (!active()) return;
      status.textContent = 'History unavailable. Reload the latest changes.';
      panel.append(button('Latest changes', () => load(topic)));
    }
  }
}
