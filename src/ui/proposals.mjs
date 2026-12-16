import { approveProposal, makeProposal, previewProposal, undoProposal } from '../domain/proposals.mjs';
import { button, editor, el, money } from './controls.mjs';

function route(title, snapshot, amount) {
  const panel = el('section', null, 'comparison');
  panel.append(el('h3', title));
  if (!snapshot?.visits.length) {
    panel.append(el('p', 'No scheduled visits'));
    return panel;
  }
  for (const [i, visit] of snapshot.visits.entries()) {
    const leg = snapshot.legs.find(item => item.toId === visit.visitId);
    const row = snapshot.timeline[i];
    const text = [visit.time, visit.name, row.fixed && 'Fixed', visit.meal && 'Meal',
      visit.durationMinutes && visit.durationMinutes + ' min', visit.timeZone,
      visit.location, visit.city, visit.mode, amount(visit.estimateMinor),
      row.breakMinutes && row.breakMinutes + ' min rest', row.waitMinutes && row.waitMinutes + ' min wait'];
    if (leg) panel.append(el('small', [leg.mode || 'Mode unknown',
      leg.minutes == null ? 'Unknown travel time' : leg.minutes + ' min',
      leg.walkingMinutes != null && leg.walkingMinutes + ' min walking',
      amount(leg.estimateMinor)].filter(Boolean).join(' · ')));
    panel.append(el('p', (i + 1) + '. ' + text.filter(Boolean).join(' · ')));
  }
  return panel;
}

function reviewFields(trip, preview) {
  const amount = value => value == null || !trip.currency ? 'Unknown' : money(value, trip.currency);
  const fields = [el('p', trip.title + ' · Only this trip will change.', 'wide')];
  const delay = preview.proposal.operations.find(operation => operation.type === 'delayChoice');
  if (delay) {
    const kept = new Set(preview.days.flatMap(day => day.after.order));
    const skipped = preview.days.flatMap(day => day.before.visits).filter(visit => !kept.has(visit.visitId));
    fields.push(el('strong', 'Start at ' + delay.startTime, 'wide'));
    if (skipped.length) fields.push(el('p', 'Pending · ' + skipped.map(v => v.name).join(', '), 'wide'));
  }
  for (const day of preview.days) {
    fields.push(el('h3', ['Day ' + (day.offset + 1), day.date].filter(Boolean).join(' · '), 'wide'),
      route('Before', day.before, amount), route('After', day.after, amount));
    if (delay) {
      const costs = preview.forecast.days.find(item => item.dayId === day.dayId);
      fields.push(el('p', (costs.incomplete ? 'Known subtotal' : 'Day forecast') + ' · '
        + amount(costs.before.knownMinor) + ' → ' + amount(costs.after.knownMinor), 'wide'));
    }
  }
  if (preview.forecast) {
    const { before, after, deltaMinor, incomplete, knownDeltaMinor } = preview.forecast;
    const label = incomplete ? 'Known subtotal' : 'Forecast';
    fields.push(el('p', label + ' · ' + amount(before.knownMinor) + ' → ' + amount(after.knownMinor), 'wide'));
    fields.push(el('strong', incomplete ? 'Incomplete prices · known change ' + amount(knownDeltaMinor)
      : 'Change in forecast · ' + amount(deltaMinor), 'wide'));
  }
  for (const warning of [...preview.blockers, ...preview.warnings]) {
    fields.push(el('p', warning, 'wide notice'));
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
    requireConsent('adjustment', 'Shorten ' + name + ' from ' + fromMinutes + ' to ' + toMinutes + ' min.');
  }
  if (preview.expense) {
    const { description, date, amountMinor, payerId, budgetOwnerId, duplicates, remainingMinor } = preview.expense;
    const names = new Map(trip.participants.map(({ id, name }, i) => [id, name || 'Traveler ' + (i + 1)]));
    names.set('shared-fund', 'Shared fund');
    fields.push(el('h3', description + ' · ' + amount(amountMinor), 'wide'),
      el('p', date + ' · Paid by ' + names.get(payerId) + ' · Budget of ' + names.get(budgetOwnerId), 'wide'),
      el('p', 'Remaining balance · ' + amount(remainingMinor), 'wide'));
    if (duplicates.length) fields.push(el('p', 'Possible duplicate. Check that this is a separate purchase.', 'wide notice'));
    requireConsent('expense', 'I confirm this payment was made and should be recorded.');
  }
  return fields;
}

// Only the local planner receives an approval callback. The caller can restrict
// access further and must never pass an external client's permission claims.
export function createReview({ trip, storage, save, index, canEdit = () => true }) {
  const current = async () => {
    const latest = await storage.loadTrip(trip.tripId);
    if (!latest || !canEdit()) throw new Error('Reopen this trip and check your access.');
    return latest;
  };

  async function review(proposal, { onDecision = () => {}, allowed = () => true } = {}) {
    const permitted = async state => await allowed(state) && canEdit();
    const state = await current();
    const preview = await previewProposal(state, proposal, { canEdit: await permitted(state), now: Date.now() });
    if (!(await permitted(state))) throw new Error('Reopen the active trip to review changes.');
    if (preview.replayed) {
      editor('Already applied', 'Close', [el('p', 'This change was already applied.', 'wide')], () => {});
      return;
    }
    const fields = reviewFields(state, preview);
    const blocked = preview.blockers.length > 0;
    const title = preview.expense ? 'Review purchase' : 'Review changes';
    const approve = preview.expense ? 'Record expense' : 'Approve changes';
    let committed = false;
    const form = editor(title, approve, fields, async data => {
      if (blocked) return;
      const latest = await current();
      const next = await approveProposal(latest, preview, {
        canEdit: await permitted(latest), now: Date.now(), confirmAdjustment: !!data.adjustment,
        confirmExpense: !!data.expense,
      });
      if (!(await permitted(latest))) throw new Error('This permission has expired.');
      if (next !== latest) await save(next, preview.days[0]?.offset ?? index);
      committed = true;
    });
    const submit = form.querySelector('button[type=submit]');
    form.querySelector('button[type=button]').textContent = 'Decline';
    form.querySelector('button[type=button]').setAttribute('aria-label', 'Decline');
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
    const error = el('p', null, 'error');
    error.hidden = true;
    error.role = 'alert';
    file.onchange = async () => {
      const input = file.files[0];
      file.value = '';
      if (!input) return;
      error.hidden = true;
      try {
        if (input.size > 1024 * 1024) throw new Error();
        await review(JSON.parse(await input.text()));
      } catch {
        error.textContent = 'Cannot review this proposal. Check the trip, permissions, format and revision.';
        error.hidden = false;
      }
    };
    panel.append(button('Review proposal file', () => file.click()), file, error);
    if (trip.proposalUndo) {
      panel.append(button('Undo approved change', () => editor('Undo approved change?', 'Undo approval', [
        el('p', 'Restore the previous itinerary. Completed visits and payments stay on record.', 'wide'),
      ], async () => {
        const latest = await current();
        if (latest.currentVersionId !== trip.currentVersionId || latest.routeRevision !== trip.routeRevision) {
          throw new Error('The itinerary changed. Reopen the trip to check the latest version.');
        }
        await save(undoProposal(latest, { canEdit: canEdit() }), index);
      })));
    }
    return panel;
  }

  return {
    review, controls,
    recover: candidate => review(makeProposal(trip, [{ type: 'recoverVisit', candidate }], crypto.randomUUID())),
  };
}
