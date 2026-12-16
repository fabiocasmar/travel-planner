import { saveTask } from './checklist.mjs';
import { reservationConflict, reservationPayment, saveReservation } from './reservations.mjs';
import { parseAmount, validateTrip } from './trips.mjs';
import { requireFields } from './validation.mjs';

const labels = new Map([
  ['date', 'date'], ['confirmed date', 'date'], ['time', 'time'], ['confirmed time', 'time'],
  ['time zone', 'zone'], ['timezone', 'zone'], ['attendees', 'attendees'], ['guests', 'attendees'],
  ['cancellation deadline', 'deadline'], ['cancel by', 'deadline'], ['currency', 'currency'],
  ['total', 'total'], ['total cost', 'total'], ['deposit', 'deposit'],
  ['penalty', 'penalty'], ['potential penalty', 'penalty'], ['cancellation penalty', 'penalty'],
  ['status', 'status'], ['provider status', 'status'],
]);

const clock = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = new Date(value + 'T00:00:00Z');
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
}
function zone(value) {
  if (!value || value.length > 100 || (value !== 'UTC' && !value.includes('/'))) return '';
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch { return ''; }
}
const nameOf = (person, i) => person.name || 'Traveler ' + (i + 1);

function attendees(people, text) {
  const chosen = new Set();
  for (const value of text.split(',')) {
    const matches = people.filter((person, i) => nameOf(person, i).toLowerCase() === value.trim().toLowerCase());
    if (matches.length !== 1 || chosen.has(matches[0].id)) return [];
    chosen.add(matches[0].id);
  }
  return people.filter(p => chosen.has(p.id)).map(p => p.id);
}

// Parse only explicit labels. No arbitrary lines, references, provider names,
// HTML, email addresses or URLs are returned to the reservation editor.
export function readConfirmation(trip, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 16384) {
    throw new TypeError('Paste a short confirmation of up to 16,384 characters.');
  }
  const values = new Map();
  for (const line of text.split(/[\r\n]+/)) {
    const split = line.indexOf(':');
    const key = split > 0 && labels.get(line.slice(0, split).trim().toLowerCase());
    const value = line.slice(split + 1).trim();
    if ((key === 'status' && value.toLowerCase() !== 'confirmed')
        || /^\s*((reservation|booking)\s+)?(cancelled|canceled|cancellation requested)\b/i.test(line)) {
      throw new TypeError('Import confirmed visits only. Verify any cancellation with the provider separately.');
    }
    if (key) values.set(key, values.has(key) ? '' : value);
  }
  const get = key => values.get(key) || '';
  function amount(key) {
    const currency = get('currency').toUpperCase();
    if (values.has('currency') && currency !== trip.currency) return '';
    const match = /^(?:([A-Z]{3})\s+)?(\d+(?:\.\d+)?)(?:\s+([A-Z]{3}))?$/i.exec(get(key));
    if (!match || (match[1] && match[3]) || (match[1] || match[3] || currency).toUpperCase() !== trip.currency) return '';
    try { parseAmount(match[2], trip.currency); } catch { return ''; }
    return match[2];
  }
  const due = get('deadline').replace(' ', 'T');
  return {
    date: date(get('date')) ? get('date') : '', time: clock(get('time')) ? get('time') : '',
    timeZone: zone(get('zone')), attendeeIds: attendees(trip.participants, get('attendees')),
    deadline: date(due.slice(0, 10)) && due[10] === 'T' && clock(due.slice(11)) ? due : '',
    total: amount('total'), deposit: amount('deposit'), penalty: amount('penalty'),
  };
}

function findActive(trip, id) {
  const record = trip.reservations?.find(item => item.reservationId === id && item.status === 'confirmed');
  if (!record) throw new TypeError('Choose a confirmed reservation in this trip.');
  return record;
}

export function setDeadlineReminder(trip, reservationId, enabled) {
  const record = findActive(trip, reservationId);
  if (!record.deadline || typeof enabled !== 'boolean') throw new TypeError('Check the cancellation deadline.');
  const existing = trip.checklist?.find(task => task.reservationId === reservationId);
  const changes = { reservationId, remind: enabled };
  if (enabled) {
    changes.status = 'open';
    if (!existing) changes.ownerId = record.attendeeIds[0];
  }
  return saveTask(trip, changes);
}

export function disableReservationReminders(trip) {
  const next = structuredClone(trip);
  for (const task of next.checklist ?? []) {
    if (task.reservationId) task.remind = false;
  }
  return validateTrip(next);
}

export function planCancellation(trip, id, planned) {
  const next = structuredClone(trip);
  const record = findActive(next, id);
  if (planned === true) record.cancellationPlanned = true;
  else if (planned === false) delete record.cancellationPlanned;
  else throw new TypeError('Choose whether to plan a cancellation.');
  return validateTrip(next);
}

// Build a candidate with the existing reservation and checklist validators.
// Only an explicit approval can return it for the planner's guarded save.
export function reviewConfirmation(trip, dayId, input) {
  requireFields(input, ['visitId', 'date', 'time', 'timeZone', 'attendeeIds', 'deadline',
    'total', 'deposit', 'penalty', ...['remind', 'paymentIds'].filter(key => key in input)]);
  const day = trip.days.find(d => d.dayId === dayId);
  if (!day?.date || day.date !== input.date || !day.visits.some(v => v.visitId === input.visitId)) {
    throw new TypeError('Choose the matching dated activity before saving this confirmation.');
  }
  if (!zone(input.timeZone)) throw new TypeError('Use a named time zone such as Region/City or UTC.');
  if ('remind' in input && typeof input.remind !== 'boolean') throw new TypeError('Check the reminder choice.');
  // This selection comes only from the local editor. The reservation validator
  // checks duplicate IDs, trip membership and allocations to other items.
  const paymentIds = 'paymentIds' in input ? input.paymentIds : [];
  if (!Array.isArray(paymentIds)) throw new TypeError('Choose payments from this trip.');
  const { visitId, date, time, timeZone, deadline, attendeeIds } = input;
  const charge = value => parseAmount(value, trip.currency);
  const next = saveReservation(trip, {
    visitId, dayId, date, time, timeZone, deadline, attendeeIds,
    amountMinor: charge(input.total), depositMinor: charge(input.deposit), penaltyMinor: charge(input.penalty),
    status: 'confirmed', providerReference: '', feeMinor: 0, paymentIds,
  });
  const record = next.reservations.at(-1);
  const proposed = input.remind ? setDeadlineReminder(next, record.reservationId, true) : next;
  const payment = reservationPayment(proposed, record);
  const names = trip.participants.flatMap((p, i) => attendeeIds.includes(p.id) ? [nameOf(p, i)] : []);
  return Object.freeze({
    date, time, timeZone, deadline, attendees: Object.freeze(names), warning: reservationConflict(next, record),
    amountMinor: record.amountMinor, depositMinor: record.depositMinor, penaltyMinor: record.penaltyMinor,
    paidMinor: payment.paidMinor, dueMinor: payment.dueMinor,
    approve(verified) {
      if (verified !== true) throw new TypeError('Verify the reservation and possible charges with the provider.');
      return structuredClone(proposed);
    },
  });
}
