import { feedback, t } from '../i18n/language.mjs';
import { historyPreview, insights, lifetime } from '../domain/history.mjs';
import { planningOf } from '../domain/trips.mjs';
import { button, el } from './controls.mjs';

function suggestionLabel(label) {
  return label.startsWith('Add ') ? t('Add ') + label.slice(4) : feedback(label);
}

export function historyAssumption(label, reason) {
  return suggestionLabel(label) + '. ' + feedback(reason);
}

function option(container, text, reason) {
  const label = el('label', null, 'choice');
  const input = el('input');
  input.type = 'checkbox';
  const copy = el('span', text);
  if (reason) copy.append(el('br'), el('small', reason));
  label.append(input, copy);
  container.append(label);
  return input;
}

export function historyControls(trip, storage, invalidate, report) {
  const panel = el('section', null, 'comparison');
  let grant, timer, inputs = [], revision = 0;

  function close() {
    ++revision;
    clearTimeout(timer);
    grant?.revoke();
    grant = null;
    inputs = [];
    panel.replaceChildren();
  }

  function reset(notice) {
    close();
    invalidate();
    if (notice) panel.append(el('p', notice, 'notice'));
    panel.append(button(t('Choose past trips'), choose));
  }

  async function choose() {
    const token = ++revision;
    try {
      const trips = (await storage.listTrips())
        .filter(t => t.tripId !== trip.tripId && planningOf(t).stage === 'Completed')
        .map(({ tripId, title, revision }) => ({ tripId, title, revision }));
      if (token !== revision || !panel.isConnected) return;
      if (!trips.length) return reset(t('Complete another trip to use its history here.'));
      const selection = el('div');
      selection.append(el('h3', t('Completed trips')));
      const sources = trips.map(source => ({ ...source, input: option(selection, source.title) }));
      selection.append(el('h3', t('Insights for this brief')));
      const fields = Object.entries(insights).map(([key, label]) => ({ key, input: option(selection, t(label)) }));
      const preview = el('div');
      selection.oninput = () => {
        ++revision;
        preview.replaceChildren();
      };
      const actions = el('div', null, 'actions tools');
      const show = button(t('Preview history'), async () => {
        const token = ++revision;
        try {
          const selected = sources.filter(item => item.input.checked);
          const permissions = fields.filter(item => item.input.checked).map(item => item.key);
          const records = await Promise.all(selected.map(item => storage.loadTrip(item.tripId)));
          if (revision !== token) return;
          if (records.some((record, i) => record?.revision !== selected[i].revision)) {
            return reset(t('A trip changed. Choose your history again.'));
          }
          const scope = historyPreview(trip, records, permissions);
          if (!Object.keys(scope.summary).length) {
            preview.replaceChildren(el('p', t('No matching records. Choose other trips or insights.')));
            return;
          }
          preview.replaceChildren(
            el('h3', t('Exact summary for the offline planner')),
            el('pre', JSON.stringify(scope.summary, null, 2), 'notes'),
            el('p', t('Only available fields appear. Walking uses saved estimates. Spending covers days with recorded net costs. Check any place names before sharing.')),
            el('p', t('Access lasts up to 10 minutes in this brief. Closing or revoking clears the summary. Nothing goes to chat.')),
            button(t('Use this summary'), async () => {
              if (revision !== token) return;
              const candidate = scope.grant(storage);
              try {
                const valid = await candidate.allowed(await storage.loadTrip(trip.tripId));
                if (revision !== token) return candidate.revoke();
                if (!valid) return reset(t('A trip changed. Choose your history again.'));
                ++revision;
                activate(scope, candidate);
              } catch (error) {
                if (token === revision) report(error);
              }
            }));
        } catch (error) {
          if (revision === token) report(error);
        }
      });
      actions.append(show, button(t('Cancel history'), () => reset(), 'quiet'));
      panel.replaceChildren(selection, actions, preview);
    } catch (error) {
      if (token === revision) report(error);
    }
  }

  function activate(scope, candidate) {
    invalidate();
    grant = candidate;
    timer = setTimeout(() => reset(t('History access expired.')), lifetime);
    const details = el('details');
    details.append(el('summary', t('Shared with this offline brief')), el('pre', JSON.stringify(scope.summary, null, 2), 'notes'));
    panel.replaceChildren(details, el('h3', t('Suggestions from selected trips')),
      el('p', t('Check only the suggestions you want. Leave the rest out. Editing your brief clears these choices.')));
    inputs = grant.choices.map(({ label, reason }) => option(panel, suggestionLabel(label), feedback(reason)));
    if (!inputs.length) panel.append(el('p', t('No matching suggestions for this trip.')));
    panel.append(button(t('Revoke history access'), () => reset(t('History access revoked.')), 'quiet danger'));
  }

  if (planningOf(trip).stage === 'Completed') panel.hidden = true;
  else panel.append(button(t('Choose past trips'), choose));
  return {
    panel, close,
    changed(input) {
      if (!panel.contains(input)) for (const box of inputs) box.checked = false;
    },
    selection() {
      const selected = inputs.flatMap((box, i) => box.checked ? [i] : []);
      return selected.length ? { grant, selected } : null;
    },
  };
}
