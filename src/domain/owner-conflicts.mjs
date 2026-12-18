// Treat linked controls as one decision. For instance, selecting an exact
// split removes the single budget owner, even though the latter has no input.
function group(name) {
  if (/^(split$|budgetOwnerId$|exact-|equal-)/.test(name)) return 'split';
  if (['type', 'plannedItemId', 'depositId'].includes(name)) return 'type';
  if (['currency', 'budget'].includes(name)) return 'currency';
  return name;
}

const index = fields => new Map(fields.map(field => [field.name, field]));
// A select's label may change with a name, day or amount. Its submitted
// value identifies the record. Keep the label on each row for display.
const same = (a, b) => a && b ? a.value === b.value && a.invalidSeparator === b.invalidSeparator : a === b;

export function compareFields(original, edited, latest) {
  const [base, local, cloud] = [original, edited, latest].map(index);
  // The beneficiary controls identify every traveler even when the saved
  // split uses one budget and has no individual share inputs. A new person
  // has no share in the draft. Include that decision in the comparison and
  // the patch so a fresh equal split cannot silently select them.
  const split = local.get('split')?.value;
  if ((split === 'equal' || split === 'exact')
    && edited.some(field => group(field.name) === 'split' && !same(field, base.get(field.name)))) {
    for (const { name, label } of latest) {
      if (!name.startsWith('benefit-') || base.has(name) || local.has(name)) continue;
      const share = split + '-' + name.slice('benefit-'.length);
      if (base.has(share) || local.has(share)) continue;
      local.set(share, {
        name: share, label: (split === 'equal' ? 'Share with ' : 'Share for ') + label,
        value: split === 'equal' ? false : '', addedShare: true,
      });
    }
  }
  const rows = [], decisions = new Map();
  for (const name of new Set([...base.keys(), ...local.keys(), ...cloud.keys()])) {
    const before = base.get(name), mine = local.get(name), saved = cloud.get(name);
    if (same(before, mine) && same(before, saved)) continue;
    const key = group(name);
    const decision = decisions.get(key) ?? { key };
    decision.local ||= !same(before, mine);
    decision.remote ||= !same(before, saved);
    decision.differs ||= !same(mine, saved);
    decisions.set(key, decision);
    rows.push({ name, before, mine, saved, decision });
  }
  for (const row of rows) {
    const { local, remote, differs } = row.decision;
    row.conflict = local && remote && differs;
  }
  function useMine(name, selected) {
    const decision = decisions.get(group(name));
    return decision?.local && (!decision.remote || selected.has(decision.key));
  }
  return {
    rows,
    // Preserve form order so dynamic controls exist before their values
    // are set. Untouched fields always come from the latest editor.
    patch(selected) {
      return [...local.values()].filter(field => useMine(field.name, selected) && !same(field, cloud.get(field.name)));
    },
    matches(fields, selected) {
      const result = index(fields);
      for (const name of new Set([...cloud.keys(), ...local.keys(), ...result.keys()])) {
        const intended = useMine(name, selected) ? local : cloud;
        if (!same(intended.get(name), result.get(name))) return false;
      }
      return true;
    },
  };
}

export function insertionExists({ kind, expenseId, visitId }, trip) {
  return kind === 'activity'
    ? trip.days.some(d => d.visits.some(v => v.visitId === visitId))
      || Boolean(trip.pendingVisits?.some(v => v.visitId === visitId))
    : trip.expenses.some(e => e.expenseId === expenseId);
}

export function locateDraft(draft, trip) {
  const { tripId, kind, itemId, dayId } = draft;
  if (!trip || trip.tripId !== tripId) return { blocked: 'Trip unavailable.' };
  if (kind === 'trip') return {};
  const day = trip.days.find(d => d.dayId === dayId);
  if (!day) return { blocked: 'This day was removed.' };
  const activity = kind === 'activity';
  const item = activity ? day.visits.find(v => v.visitId === itemId)
    : trip.expenses.find(e => e.expenseId === itemId && e.dayId === dayId);
  if (itemId && (!item || (activity && trip.visitFacts?.some(f => f.visitId === itemId)))) {
    return { blocked: 'This item was moved, removed or completed.' };
  }
  if (!itemId && insertionExists(draft, trip)) {
    const inserted = activity ? day.visits.find(v => v.visitId === draft.visitId)
      : trip.expenses.find(e => e.expenseId === draft.expenseId && e.dayId === dayId);
    return { day, item: inserted, blocked: 'This ' + kind + ' was already saved. Check the saved record before editing again.' };
  }
  if (draft.currency != null && draft.currency !== trip.currency) {
    return { day, item, blocked: 'The currency changed. Check the amounts in a new form.' };
  }
  if (draft.date != null && day.date !== draft.date) {
    return { day, item, blocked: 'The day changed. Check the date in a new form.' };
  }
  // Undo can remove all traces of a newly inserted activity. A changed
  // revision and a missing ID cannot distinguish Undo from a failed save.
  if (activity && !itemId && draft.unconfirmed && trip.revision > draft.revision) {
    return { day, confirmInsert: true };
  }
  return { day, item };
}

const hiddenEdit = 'Edited (saved text hidden)';

// The draft contains snapshots, not a keystroke history. A replacement or
// deletion can leave saved fragments anywhere, even between two new words.
// Show additions only when the complete original is accounted for.
function insertedText(before, value, translate) {
  if (value.length <= before.length) return translate(hiddenEdit);
  let additions;
  if (value.includes(before)) additions = value.replaceAll(before, '…');
  else {
    // One insertion in the middle leaves both sides of the original intact.
    let start = 0;
    while (start < before.length && before[start] === value[start]) start++;
    const added = value.length - before.length;
    let end = before.length;
    while (end && before[end - 1] === value[end - 1 + added]) end--;
    // Overlapping matches can splice part of one saved name into another.
    // Only spaces and list separators are safe to assign to either side.
    if (end > start || /[^\s,]/u.test(before.slice(end, start))) return translate(hiddenEdit);
    additions = '…' + value.slice(start, start + added) + '…';
  }
  // An insertion may itself repeat a saved name or number. Normalize for
  // comparison only, keeping genuinely new input in its original spelling.
  const words = /[\p{L}\p{M}]+|\p{N}+/gu;
  const key = word => word.normalize('NFKC').toLowerCase();
  const saved = new Set((before.match(words) ?? []).map(key));
  return additions.replace(words, word => saved.has(key(word)) ? '…' : word);
}

function inputText(name, value, before, translate) {
  if (name.endsWith('Id')) return translate('Selection changed');
  if (typeof value === 'boolean') return translate(value ? 'Yes' : 'No');
  if (!value) return translate('Empty');
  if (before && ['title', 'notes', 'timeWindow', 'note', 'name', 'description', 'location', 'city',
    'timeZone', 'travelers', 'destinations'].includes(name)) return insertedText(before, value, translate);
  return value;
}

// Denied reads must never expose original values, linked record IDs, or
// saved names embedded in dynamic controls. Keep only changed user inputs.
export function unsavedInput({ base, fields }, translate = text => text) {
  const original = index(base);
  const changes = [];
  const positions = { exact: 0, equal: 0, benefit: 0 };
  for (const { name, label, value } of fields) {
    const kind = name.match(/^(exact|equal|benefit)-/)?.[1];
    if (kind) positions[kind]++;
    const before = original.get(name)?.value;
    if (before === value) continue;
    // Equal shares start selected, while beneficiary boxes start clear.
    const defaultValue = typeof value === 'boolean' ? kind === 'equal' : '';
    if (before === undefined && value === defaultValue) continue;
    const title = kind ? translate(kind === 'benefit' ? 'Beneficiary ' : 'Share ') + positions[kind]
      : name === 'estimate' ? translate('Estimate') : label;
    changes.push(title + ' · ' + inputText(name, value, before, translate));
  }
  return changes.join('\n');
}
