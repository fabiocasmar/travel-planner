import { calendarDate, feedback, t, travelMode } from '../i18n/language.mjs';
import { approveProposal, makeProposal, previewProposal, undoProposal } from '../domain/proposals.mjs';
import { button, editor, el, money, tripAlert } from './controls.mjs';

function route(title, snapshot, amount) {
  const panel = el('section', null, 'comparison');
  panel.append(el('h3', title));
  if (!snapshot?.visits.length) {
    panel.append(el('p', t('No scheduled visits')));
    return panel;
  }
  for (const [i, visit] of snapshot.visits.entries()) {
    const leg = snapshot.legs.find(item => item.toId === visit.visitId);
    const row = snapshot.timeline[i];
    const text = [visit.time, visit.name, row.fixed && t('Fixed'), visit.meal && t('Meal'),
      visit.durationMinutes && visit.durationMinutes + t(' min'), visit.timeZone,
      visit.location, visit.city, travelMode(visit.mode), amount(visit.estimateMinor),
      row.breakMinutes && row.breakMinutes + t(' min rest'), row.waitMinutes && row.waitMinutes + t(' min wait')];
    if (leg) panel.append(el('small', [travelMode(leg.mode) || t('Mode unknown'),
      leg.minutes == null ? t('Unknown travel time') : leg.minutes + t(' min'),
      leg.walkingMinutes != null && leg.walkingMinutes + t(' min walking'),
      amount(leg.estimateMinor)].filter(Boolean).join(' · ')));
    panel.append(el('p', (i + 1) + '. ' + text.filter(Boolean).join(' · ')));
  }
  return panel;
}

function reviewFields(trip, preview) {
  const amount = value => value == null || !trip.currency ? t('Unknown') : money(value, trip.currency);
  const fields = [el('p', trip.title + t(' · Only this trip will change.'), 'wide')];
  const delay = preview.proposal.operations.find(operation => operation.type === 'delayChoice');
  if (delay) {
    const kept = new Set(preview.days.flatMap(day => day.after.order));
    const skipped = preview.days.flatMap(day => day.before.visits).filter(visit => !kept.has(visit.visitId));
    fields.push(el('strong', t('Start at ') + delay.startTime, 'wide'));
    if (skipped.length) fields.push(el('p', t('Pending · ') + skipped.map(v => v.name).join(', '), 'wide'));
  }
  for (const day of preview.days) {
    fields.push(el('h3', [t('Day ') + (day.offset + 1), calendarDate(day.date)].filter(Boolean).join(' · '), 'wide'),
      route(t('Before'), day.before, amount), route(t('After'), day.after, amount));
    if (delay) {
      const costs = preview.forecast.days.find(item => item.dayId === day.dayId);
      fields.push(el('p', (costs.incomplete ? t('Known subtotal') : t('Day forecast')) + ' · '
        + amount(costs.before.knownMinor) + ' → ' + amount(costs.after.knownMinor), 'wide'));
    }
  }
  if (preview.forecast) {
    const { before, after, deltaMinor, incomplete, knownDeltaMinor } = preview.forecast;
    const label = incomplete ? t('Known subtotal') : t('Forecast');
    fields.push(el('p', label + ' · ' + amount(before.knownMinor) + ' → ' + amount(after.knownMinor), 'wide'));
    fields.push(el('strong', incomplete ? t('Incomplete prices · known change ') + amount(knownDeltaMinor)
      : t('Change in forecast · ') + amount(deltaMinor), 'wide'));
  }
  for (const warning of [...preview.blockers, ...preview.warnings]) {
    fields.push(el('p', feedback(warning), 'wide notice'));
  }
  const requireConsent = (name, text) => {
    const label = el('label', null, 'choice wide');
    const box = el('input');
    Object.assign(box, { type: 'checkbox', required: true, name });
    label.append(box, el('span', text));
    fields.push(label);
  };
  if (preview.adjustment) {
    const { name, fromMinutes, toMinutes } = preview.adjustment;
    requireConsent('adjustment', t('Shorten ') + name + t(' from ') + fromMinutes + t(' to ') + toMinutes + t(' min.'));
  }
  if (preview.expense) {
    const { description, date, amountMinor, payerId, budgetOwnerId, duplicates, remainingMinor } = preview.expense;
    const names = new Map(trip.participants.map(({ id, name }, i) => [id, name || t('Traveler ') + (i + 1)]));
    names.set('shared-fund', t('Shared fund'));
    fields.push(el('h3', description + ' · ' + amount(amountMinor), 'wide'),
      el('p', calendarDate(date) + t(' · Paid by ') + names.get(payerId) + t(' · Budget of ') + names.get(budgetOwnerId), 'wide'),
      el('p', t('Remaining balance · ') + amount(remainingMinor), 'wide'));
    if (duplicates.length) fields.push(el('p', t('Possible duplicate. Check that this is a separate purchase.'), 'wide notice'));
    requireConsent('expense', t('I confirm this payment was made and should be recorded.'));
  }
  return fields;
}

// Only the local planner receives an approval callback. The caller can restrict
// access further and must never pass an external client's permission claims.
export function createReview({ trip, storage, save, index, canEdit = () => true }) {
  const current = async () => {
    const latest = await storage.loadTrip(trip.tripId);
    if (latest?.tripId !== trip.tripId || !canEdit()) throw new Error(t('Reopen this trip and check your access.'));
    return latest;
  };

  async function review(proposal, { onDecision = () => {}, allowed = () => true, disruption, explanation } = {}) {
    const permitted = async state => await allowed(state) && canEdit();
    const state = await current();
    const preview = await previewProposal(state, proposal, {
      canEdit: await permitted(state), disruption: disruption?.(), now: Date.now(),
    });
    if (!(await permitted(state))) throw new Error(t('Reopen the active trip to review changes.'));
    if (preview.replayed) {
      editor(t('Already applied'), t('Close'), [el('p', t('This change was already applied.'), 'wide')], () => {});
      return;
    }
    const fields = reviewFields(state, preview);
    if (explanation) fields.unshift(explanation());
    const blocked = preview.blockers.length > 0;
    const title = preview.expense ? t('Review purchase') : t('Review changes');
    const approve = preview.expense ? t('Record expense') : t('Approve changes');
    let committed = false;
    const form = editor(title, approve, fields, async data => {
      if (blocked) return;
      const latest = await current();
      const next = await approveProposal(latest, preview, {
        canEdit: await permitted(latest), now: Date.now(), confirmAdjustment: !!data.adjustment,
        confirmExpense: !!data.expense, disruption: disruption?.(),
      });
      if (!(await permitted(latest))) throw new Error(t('This permission has expired.'));
      if (next !== latest) await save(next, preview.days[0]?.offset ?? index);
      committed = true;
    });
    const submit = form.querySelector('button[type=submit]');
    form.querySelector('button[type=button]').textContent = t('Decline');
    form.querySelector('button[type=button]').setAttribute('aria-label', t('Decline'));
    const update = () => {
      submit.disabled = blocked || !!form.querySelector('input:required:not(:checked)');
    };
    form.onchange = update;
    update();
    form.closest('dialog').addEventListener('close', () => onDecision(committed ? 'approved' : 'declined'));
  }

  function controls() {
    const panel = el('div', null, 'actions tools');
    const file = el('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.id = 'proposal-file';
    file.hidden = true;
    const error = tripAlert(trip, 'proposal');
    const open = button(t('Review proposal file'), () => file.click());
    error.bindPending(busy => { open.disabled = file.disabled = busy; });
    file.onchange = () => error.run(async () => {
      const input = file.files[0];
      file.value = '';
      if (!input) return;
      try {
        if (input.size > 1024 * 1024) throw new Error();
        await review(JSON.parse(await input.text()));
      } catch {
        error.show(() => t('Cannot review this proposal. Check the trip, permissions, format and revision.'));
      }
    });
    panel.append(open, file, error.node);
    if (trip.proposalUndo) {
      panel.append(button(t('Undo approved change'), () => editor(t('Undo approved change?'), t('Undo approval'), [
        el('p', t('Restore the previous itinerary. Completed visits and payments stay on record.'), 'wide'),
      ], async () => {
        const latest = await current();
        if (latest.currentVersionId !== trip.currentVersionId || latest.routeRevision !== trip.routeRevision) {
          throw new Error(t('The itinerary changed. Reopen the trip to check the latest version.'));
        }
        await save(undoProposal(latest, { canEdit: canEdit() }), index);
      })));
    }
    return panel;
  }

  return {
    current, review, controls,
    recover: candidate => review(makeProposal(trip, [{ type: 'recoverVisit', candidate }], crypto.randomUUID())),
  };
}
