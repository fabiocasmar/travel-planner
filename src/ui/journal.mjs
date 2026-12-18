import { changeJournal, maxEntries, maxReflection } from '../domain/journal.mjs';
import { maxHistoryTrips, personalStats, recap, StatisticsSelectionError } from '../domain/travel-stats.mjs';
import { planningOf } from '../domain/trips.mjs';
import { calendarDate, feedback, t } from '../i18n/language.mjs';
import { readJournal, writeJournal } from '../storage/journal.mjs';
import { button, el, field, select } from './controls.mjs';
import { countryName, exportReview, placeLabel, reportPanel } from './journal-recap.mjs';

function entryForm(entry, visits, save, cancel) {
  const form = el('form', null, 'fields');
  form.autocomplete = 'off';
  const linked = visits.find(visit => visit.visitId === entry?.visitId && visit.date === entry.date);
  // A visit may now exist on another date. Use a distinct option that
  // cannot be a visit ID, so choosing the new date is always deliberate.
  const keep = ':original';
  const unmatched = entry?.visitId && !linked;
  const choice = select(t('Confirmed visit'), 'visit', [
    ...(unmatched ? [[keep, t('Keep original visit link')]] : []),
    ['', entry?.visitId ? t('Remove visit link') : t('Reflection only')],
    ...visits.map(visit => [visit.visitId, calendarDate(visit.date) + ' · ' + placeLabel(visit)]),
  ], unmatched ? keep : linked?.visitId);
  choice.className = 'wide';
  const warning = el('small', t('Visit no longer confirmed on this date.'), 'wide');
  warning.id = 'journal-unconfirmed';
  const unlink = field(t('Remove the link, favorite mark and country or region when I save.'),
    'unlink', 'yes', { type: 'checkbox', required: true });
  unlink.className = 'choice wide';
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const date = field(t('Entry date'), 'date', entry?.date ?? today, { type: 'date', required: true });
  const country = field(t('Country or region code'), 'country', entry?.country, { maxLength: 2, autocapitalize: 'characters' });
  const favorite = field(t('Favorite'), 'favorite', 'yes', { type: 'checkbox', checked: Boolean(entry?.favorite) });
  favorite.className = 'choice wide';
  const label = el('label', t('Reflection'), 'wide');
  const note = el('textarea');
  Object.assign(note, { name: 'reflection', rows: 4, maxLength: maxReflection, value: entry?.reflection ?? '' });
  // Textareas normalize line endings. Keep the original bytes when
  // only the visit, country or favorite mark changes.
  const initialText = note.value;
  label.append(note);
  const selectedVisit = () => choice.lastChild.value === keep ? entry
    : visits.find(visit => visit.visitId === choice.lastChild.value);
  const match = () => {
    const visit = selectedVisit();
    warning.hidden = choice.lastChild.value !== keep;
    if (warning.hidden) choice.lastChild.removeAttribute('aria-describedby');
    else choice.lastChild.setAttribute('aria-describedby', warning.id);
    if (entry?.visitId && !visit) warning.after(unlink);
    else unlink.remove();
    unlink.lastChild.checked = false;
    date.lastChild.readOnly = Boolean(visit);
    if (visit) date.lastChild.value = visit.date;
    // Keep the values in the form if the traveler changes their mind.
    country.lastChild.disabled = favorite.lastChild.disabled = !visit;
    note.required = !visit || !favorite.lastChild.checked;
  };
  choice.lastChild.onchange = favorite.lastChild.onchange = match;
  match();
  const submit = el('button', t('Save entry'));
  submit.type = 'submit';
  const actions = el('div', null, 'actions tools wide');
  actions.append(button(t('Cancel'), cancel, 'quiet'), submit);
  form.append(choice, warning, date, country,
    el('small', t('Choose a visit to mark a favorite or add an optional two-letter country or region code.'), 'wide'),
    favorite, label, el('small', t('Write a reflection or mark a favorite. Up to {0} characters.', maxReflection), 'wide'), actions);
  form.onsubmit = event => {
    event.preventDefault();
    const visit = selectedVisit();
    const removing = entry?.visitId && !visit;
    if (removing && !unlink.lastChild.checked) return unlink.lastChild.reportValidity();
    // Only ASCII letters can form a code. Unicode case expansion can
    // otherwise turn one unrelated character into a valid two-letter code.
    const code = visit ? country.lastChild.value.trim() : '';
    save({ type: removing ? 'unlink' : entry ? 'edit' : 'add', entry: {
      entryId: entry?.entryId ?? crypto.randomUUID(), visitId: visit?.visitId ?? null, date: visit?.date ?? date.lastChild.value,
      country: /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : code,
      favorite: Boolean(visit && favorite.lastChild.checked),
      reflection: entry && note.value === initialText ? entry.reflection : note.value,
    } });
  };
  return form;
}

function openJournal(trip, storage) {
  const dialog = el('dialog', null, 'journal');
  dialog.setAttribute('aria-label', t('Travel journal'));
  const header = el('div', null, 'row');
  const close = button(t('Close journal'), () => dialog.close(), 'quiet');
  header.append(el('h2', t('Travel journal')), close);
  const nav = el('div', null, 'actions tools');
  const content = el('div');
  const status = el('small');
  const error = el('p', null, 'error');
  error.role = 'alert';
  error.hidden = true;
  error.tabIndex = content.tabIndex = -1;
  status.role = 'status';
  dialog.append(header, nav, status, error, content);
  let book, busy = false;
  function alert(message) {
    error.textContent = message;
    error.hidden = false;
    error.focus();
  }
  function show(active, ...nodes) {
    error.hidden = true;
    content.replaceChildren(...nodes);
    nav.hidden = !active;
    for (const tab of nav.children) tab.setAttribute('aria-pressed', String(tab === active));
    content.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }

  // Writes never replay automatically. An uncertain result is checked by
  // opening a new journal view. A denied or stale view retains no entries.
  async function run(work, done, write = false) {
    if (busy || !dialog.open) return;
    busy = nav.inert = content.inert = true;
    close.disabled = write;
    if (write) dialog.setAttribute('closedby', 'none');
    status.textContent = write ? t('Saving journal…') : t('Checking saved data…');
    error.hidden = true;
    try {
      const result = await work();
      content.inert = false;
      if (dialog.open) done(result);
    } catch (cause) {
      if (!dialog.open) return;
      if (cause instanceof StatisticsSelectionError || (write && [413, 422].includes(cause.status))) {
        return alert(feedback(cause.message));
      }
      book = null;
      show(null);
      if (cause.status === 403) alert(t('Journal access is no longer available. Reopen My trips.'));
      else if (cause.status === 409 || cause.message?.includes('changed')) {
        alert(t('The trip or journal changed. Reopen the trip to see the latest version.'));
      } else if (write) alert(t('Could not confirm the journal change. Reopen the journal before trying again.'));
      else alert(t('Could not open the latest journal data. Reopen the trip and try again.'));
    } finally {
      busy = nav.inert = content.inert = close.disabled = false;
      dialog.removeAttribute('closedby');
      status.textContent = '';
    }
  }
  function verify(done) {
    return run(async () => {
      const fresh = await readJournal(trip);
      if (fresh.revision !== book.revision) throw new Error('Journal changed.');
    }, done);
  }
  function save(change) {
    try { changeJournal(trip, book, change); }
    catch (cause) { return alert(feedback(cause.message)); }
    return run(() => writeJournal(trip, book.revision, change), saved => {
      book = saved;
      entries();
    }, true);
  }
  function edit(entry) {
    show(null, el('h3', entry ? t('Edit entry') : t('Add entry')), entryForm(entry, recap(trip, book).visits, save, entries));
    content.querySelector('select').focus();
  }
  function remove(entry) {
    const date = calendarDate(entry.date);
    const prompt = entry.favorite ? t('Remove this entry dated {0} and its favorite mark?', date)
      : t('Remove this entry dated {0}?', date);
    show(null, el('h3', t('Delete entry')), el('p', prompt),
      button(t('Cancel'), entries, 'quiet'),
      button(t('Confirm removal'), () => save({ type: 'delete', entryId: entry.entryId }), 'quiet danger'));
  }
  function entries() {
    const visits = recap(trip, book).visits;
    const list = el('div');
    const ordered = [...book.entries].reverse().sort((a, b) => b.date.localeCompare(a.date));
    for (const entry of ordered) {
      const visit = visits.find(row => row.visitId === entry.visitId && row.date === entry.date);
      const article = el('article');
      article.append(el('strong', calendarDate(entry.date)));
      if (visit) article.append(el('p', [entry.favorite && '★ ' + t('Favorite'), placeLabel(visit),
        entry.country && countryName(entry.country)].filter(Boolean).join(' · ')));
      else if (entry.visitId) article.append(el('p', t('Visit no longer confirmed on this date.')));
      const actions = el('div', null, 'actions tools');
      if (entry.reflection) {
        const reveal = button(t('Show reflection'), () => {
          function display(visible) {
            note.replaceChildren(...(visible ? [el('p', entry.reflection)] : []));
            const text = visible ? t('Hide reflection') : t('Show reflection');
            reveal.textContent = text;
            reveal.setAttribute('aria-label', text);
            reveal.setAttribute('aria-expanded', String(visible));
            reveal.focus();
          }
          if (note.hasChildNodes()) display(false);
          else verify(() => display(true));
        });
        reveal.setAttribute('aria-expanded', 'false');
        const note = el('div', null, 'journal-note');
        article.append(note);
        actions.append(reveal);
      }
      actions.append(button(t('Edit entry'), () => verify(() => edit(entry)), 'quiet'),
        button(t('Delete entry'), () => remove(entry), 'quiet danger'));
      article.append(actions);
      list.append(article);
    }
    if (!ordered.length) list.append(el('p', t('No journal entries yet.')));
    const add = button(t('Add entry'), () => edit(), '');
    add.disabled = ordered.length >= maxEntries;
    show(entryTab, el('p', t('Keep your planner session private. Journal entries stay out of trip backups, copies and shared views.')),
      el('small', t('{0} of {1} entries', ordered.length, maxEntries)), add, list);
  }

  function summary() {
    show(recapTab, reportPanel(recap(trip, book)),
      button(t('Review redacted export'), () => show(recapTab, exportReview(trip, verify, summary))));
  }
  function statistics() {
    run(() => storage.listTrips(), rows => {
      const completed = rows.filter(item => planningOf(item).stage === 'Completed');
      if (!completed.length) return show(historyTab, el('p', t('Complete a trip to include it in your statistics.')));
      const list = el('div', null, 'journal-trips');
      const result = el('div');
      const selected = new Set();
      const compare = button(t('Compare selected trips'), () => {
        result.replaceChildren();
        run(async () => {
          const sources = [];
          for (const item of selected) {
            const current = await storage.loadTrip(item.tripId);
            if (!current || current.revision !== item.revision || planningOf(current).stage !== 'Completed') {
              throw new Error('Trip changed.');
            }
            sources.push({ trip: current, journal: await readJournal(current) });
          }
          return personalStats(sources);
        }, stats => {
          result.replaceChildren(reportPanel(stats));
          result.tabIndex = -1;
          result.focus();
        });
      }, '');
      compare.disabled = true;
      for (const [i, item] of completed.entries()) {
        const label = field([i + 1, item.title, calendarDate(item.startDate)].filter(Boolean).join(' · '),
          'trip-' + i, 'yes', { type: 'checkbox' });
        label.className = 'choice';
        label.lastChild.onchange = () => {
          result.replaceChildren();
          if (label.lastChild.checked) selected.add(item);
          else selected.delete(item);
          compare.disabled = !selected.size || selected.size > maxHistoryTrips;
          if (selected.size > maxHistoryTrips) alert(t('Choose up to {0} completed trips.', maxHistoryTrips));
          else error.hidden = true;
        };
        list.append(label);
      }
      show(historyTab, el('p', t('Choose up to {0} completed trips.', maxHistoryTrips)), list, compare, result);
    });
  }

  const entryTab = button(t('Entries'), () => verify(entries));
  const recapTab = button(t('Trip recap'), () => verify(summary));
  const historyTab = button(t('Personal statistics'), statistics);
  nav.append(entryTab, recapTab, historyTab);
  nav.hidden = true;
  dialog.onkeydown = event => { if (close.disabled && event.key === 'Escape') event.preventDefault(); };
  dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  run(() => readJournal(trip), saved => {
    book = saved;
    entries();
  });
}

export function journalButton(trip, storage) {
  return button(t('Travel journal'), () => openJournal(trip, storage));
}
