import { bindText, calendarDate, decimalText, money, t } from '../i18n/language.mjs';
import { modes } from '../domain/transport.mjs';
import { sharedFund } from '../domain/ledger.mjs';
import { button, el } from './controls.mjs';

// A comparison can be open outside a modal. Bind text in place so changing
// language never resets the owner's choices or starts another cloud read.
export const live = (tag, read, style) => bindText(el(tag, null, style), read);
export const action = (read, run, style) => bindText(button('', run, style), read, read);

const titles = new Map([
  ['title', 'Trip name'], ['destinations', 'Destinations'], ['startDate', 'Start date'], ['endDate', 'End date'],
  ['travelers', 'Travelers'], ['currency', 'Currency'], ['budget', 'Budget'], ['notes', 'Notes'],
  ['timeWindow', 'Time window'], ['relativeDays', 'Approximate days'],
  ['name', 'Activity name'], ['location', 'Location'], ['city', 'City'], ['timeZone', 'Time zone'], ['mode', 'Transport mode'],
  ['time', 'Local time'], ['duration', 'Duration in minutes'], ['fixed', 'Fixed time'], ['note', 'Note'],
  ['description', 'Description'], ['amount', 'Amount'], ['payerId', 'Paid by'], ['date', 'Payment date'],
  ['split', 'Split'], ['budgetOwnerId', 'Budget owner'], ['reimburse', 'Track repayments to the payer'],
  ['category', 'Expense category'], ['plannedItemId', 'Planned item'], ['type', 'Payment type'], ['depositId', 'Apply deposit'],
]);
const sharePrefix = name => name.startsWith('exact-') ? 'Share for ' : name.startsWith('equal-') ? 'Share with ' : '';
const isAmount = name => ['budget', 'estimate', 'amount'].includes(name) || name.startsWith('exact-');

export function fieldLabel({ name, label, onePerLine }) {
  if (name === 'destinations' && onePerLine) return t('Destinations · one per line');
  if (titles.has(name)) return t(titles.get(name));
  if (name === 'estimate') return t('Estimate · ') + label.slice(-3);
  const prefix = sharePrefix(name);
  return prefix ? t(prefix) + label.slice(prefix.length) : label;
}

function choiceText({ name, value, choice }) {
  if (name === 'split') return t({ exact: 'Exact amounts', equal: 'Equal shares', one: 'One budget' }[value]);
  if (name === 'type') return value === 'deposit' ? t('Deposit') : t('Purchase');
  if (name === 'category') return value ? t(value) : t('Automatic');
  if (name === 'mode') {
    const mode = modes.find(item => item.id === value);
    return mode ? t(mode.label) : value || t('Choose travel mode');
  }
  if (['budgetOwnerId', 'payerId'].includes(name) && value === sharedFund) return t('Shared fund');
  if (name === 'plannedItemId' && !value) return t('Unlinked');
  if (name === 'depositId' && !value) return t('None');
  // Older drafts carry the displayed choice as one opaque string. Never
  // infer an amount, date or traveler name by parsing a translated label.
  if (typeof choice === 'string') return choice;
  if (name === 'plannedItemId') {
    const prefix = choice.day == null ? t('Pending · ') : t('Day ') + choice.day + ' · ';
    return prefix + choice.name;
  }
  if (name === 'depositId') {
    return [choice.description, money(choice.amountMinor, choice.currency), calendarDate(choice.date)].join(' · ');
  }
  return t('Traveler ') + choice.traveler;
}

export function displayInput(name, value) {
  if (['startDate', 'endDate', 'date'].includes(name)) return calendarDate(value);
  return isAmount(name) ? decimalText(value) : value;
}

export function fieldValue(field) {
  if (!field) return t('Unavailable');
  const { name, choice, value, invalidSeparator } = field;
  if (typeof value === 'boolean') return value ? t('Yes') : t('No');
  if (choice != null) return choiceText(field);
  if (invalidSeparator) return value;
  return value ? displayInput(name, value) : t('Empty');
}

// Capture only what was already visible in the selected option. Preserve
// native identifiers as the submitted values and format labels at display.
function choiceOf({ name, value, selectedOptions }, trip) {
  if (trip && value) {
    if (name === 'plannedItemId') {
      const day = trip.days.find(row => row.visits.some(visit => visit.visitId === value));
      const item = (day?.visits ?? trip.pendingVisits)?.find(visit => visit.visitId === value);
      if (item) return { name: item.name, day: day && day.offset + 1 };
    }
    if (name === 'depositId') {
      const item = trip.expenses.find(row => row.expenseId === value && row.isDeposit);
      if (item) return { description: item.description, amountMinor: item.amountMinor, date: item.date, currency: trip.currency };
    }
    if (name === 'payerId' || name === 'budgetOwnerId') {
      const i = trip.participants.findIndex(person => person.id === value && !person.name);
      if (i >= 0) return { traveler: i + 1 };
    }
  }
  return selectedOptions?.[0]?.text;
}

export function readField(input, label, trip) {
  const { name } = input;
  const prefix = sharePrefix(name);
  if (prefix) label = prefix + label.slice(t(prefix).length);
  const value = input.type === 'checkbox' ? input.checked : input.value;
  const field = { name, label, value, choice: choiceOf(input, trip) };
  if (name === 'destinations') {
    // An explicit false distinguishes today's simple lists from older
    // drafts that joined even compound names with the same separator.
    field.onePerLine = input.type === 'textarea';
    if (input.hasAttribute('data-review-destinations')) field.reviewDestinations = true;
  }
  if (isAmount(name)) {
    // Canonical text keeps unfinished input exact. Never reinterpret grouping
    // as a decimal after the owner chooses a different language.
    if (input.hasAttribute('data-invalid-decimal') || value.includes(decimalText('.') === ',' ? '.' : ',')) {
      field.invalidSeparator = true;
    } else field.value = value.replace(',', '.');
  }
  return field;
}

// Older editors joined the saved list with commas. Match whole known
// names before treating a comma as a separator for new entries.
function legacyDestinations(value, original) {
  const saved = original.split('\n');
  if (value === saved.join(', ')) return { value: original };
  const known = [...new Set(saved)].sort((a, b) => b.length - a.length);
  const lines = [];
  let rest = value.trim(), ambiguous = false;
  while (rest) {
    const matches = known.filter(name => rest.startsWith(name) && /^\s*(,|$)/.test(rest.slice(name.length)));
    const entry = matches[0] ?? rest.split(',', 1)[0];
    ambiguous ||= matches.length > 1 || !entry.trim();
    if (entry.trim()) lines.push(entry.trim());
    rest = rest.slice(entry.length).trimStart().slice(1).trimStart();
  }
  // A changed or removed compound name no longer identifies its boundary.
  const reviewDestinations = ambiguous || known.some(name => name.includes(',') && !lines.includes(name));
  return { value: lines.join('\n'), reviewDestinations };
}

// A newer revision may have removed the only evidence of a compound name.
// Match the original list first, then use those names to interpret the edit.
// Keep this conversion local to the comparison, including its detached form.
export function alignDestinations(draft, saved) {
  if (draft.kind !== 'trip') return draft;
  const before = draft.base?.find(field => field.name === 'destinations');
  if (!before || before.onePerLine) return draft;
  const legacy = before.onePerLine == null && before.value.includes(',');
  if (!legacy && !saved.some(name => name.includes(','))) return draft;
  const original = legacy && legacyDestinations(before.value, saved.join('\n'));
  const uncertain = legacy && (original.reviewDestinations || !saved.some(name => name.includes(','))
    || original.value.split('\n').some(name => !saved.includes(name)));
  const align = fields => fields.map(field => {
    if (field.name !== 'destinations' || field.onePerLine) return field;
    const result = legacy ? legacyDestinations(field.value, original.value)
      : { value: field.value.split(',').map(name => name.trim()).join('\n') };
    return { ...field, onePerLine: true, value: result.value, reviewDestinations: uncertain || result.reviewDestinations };
  });
  return { ...draft, base: align(draft.base), fields: align(draft.fields) };
}

export function restoreField(input, field) {
  if (field.name === 'destinations' && input.type === 'textarea') {
    // The second pass restores dependent controls. Only the first pass
    // has the original list of authoritative names for this revision.
    if (!field.onePerLine && input.hasAttribute('data-legacy-restored')) return;
    const restored = field.onePerLine ? field : legacyDestinations(field.value, input.value);
    if (!field.onePerLine) input.dataset.legacyRestored = '';
    input.value = restored.value;
    if (restored.reviewDestinations && !input.hasAttribute('data-review-destinations')) {
      input.dataset.reviewDestinations = '';
      const label = el('label', null, 'wide choice');
      label.append(Object.assign(el('input'), { type: 'checkbox', required: true }),
        el('span', t('I checked the recovered destinations, one per line.')));
      input.closest('label').after(label);
    }
    return;
  }
  if (input.type === 'checkbox') input.checked = field.value;
  else if (!isAmount(field.name)) input.value = field.value;
  else if (field.invalidSeparator || field.value.includes(',')) {
    input.value = field.value;
    if (input.hasAttribute('data-invalid-decimal')) return;
    input.dataset.invalidDecimal = '';
    input.addEventListener('input', () => { delete input.dataset.invalidDecimal; }, { once: true });
  } else input.value = decimalText(field.value);
}
