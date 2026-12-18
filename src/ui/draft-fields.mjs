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
  if (name === 'destinations' && input.type === 'textarea') field.onePerLine = true;
  if (isAmount(name)) {
    // Canonical text keeps unfinished input exact. Never reinterpret grouping
    // as a decimal after the owner chooses a different language.
    if (input.hasAttribute('data-invalid-decimal') || value.includes(decimalText('.') === ',' ? '.' : ',')) {
      field.invalidSeparator = true;
    } else field.value = value.replace(',', '.');
  }
  return field;
}

export function restoreField(input, field) {
  // An older, unchanged draft joined all destinations with commas.
  // Keep the original list from this revision when the text matches.
  if (field.name === 'destinations' && !field.onePerLine && input.type === 'textarea'
      && field.value === input.value.replaceAll('\n', ', ')) return;
  if (input.type === 'checkbox') input.checked = field.value;
  else if (!isAmount(field.name)) input.value = field.value;
  else if (field.invalidSeparator || field.value.includes(',')) {
    input.value = field.value;
    if (input.hasAttribute('data-invalid-decimal')) return;
    input.dataset.invalidDecimal = '';
    input.addEventListener('input', () => { delete input.dataset.invalidDecimal; }, { once: true });
  } else input.value = decimalText(field.value);
}
