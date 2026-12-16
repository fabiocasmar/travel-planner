import { requireFields } from './validation.mjs';

function check(valid, message = 'Check the reservation details.') {
  if (!valid) throw new TypeError(message);
}

export function activeReservation(trip, visitId) {
  return trip.reservations?.find(r => r.visitId === visitId && r.status === 'confirmed');
}

export function reservationConflict(trip, record) {
  if (record.status !== 'confirmed' || trip.visitFacts?.some(f => f.visitId === record.visitId)) return '';
  const day = trip.days.find(d => d.visits.some(v => v.visitId === record.visitId));
  if (!day) return 'This activity left the itinerary. The reservation is still active with the provider.';
  const visit = day.visits.find(v => v.visitId === record.visitId);
  if (day.date !== record.date || visit.time !== record.time || visit.timeZone !== record.timeZone) {
    return 'The itinerary differs from the confirmed reservation. Check the local date, time and time zone.';
  }
  return '';
}

export function reservationCost(record) {
  return record.status === 'confirmed' ? record.amountMinor : record.feeMinor;
}

export function validateReservations(trip, { register, midnight, dayIds, visits, people, payments, targets }) {
  check(trip.startDate && trip.currency && Array.isArray(trip.reservations),
    'Set the trip dates and currency before recording reservations.');
  const booked = new Set();
  const validAmount = n => Number.isSafeInteger(n) && n >= 0;
  const clock = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  for (const r of trip.reservations) {
    requireFields(r, ['reservationId', 'dayId', 'visitId', 'date', 'time', 'timeZone', 'deadline',
      'amountMinor', 'depositMinor', 'penaltyMinor', 'feeMinor', 'providerReference', 'attendeeIds',
      'paymentIds', 'status', 'refunds', ...('cancellationPlanned' in r ? ['cancellationPlanned'] : [])]);
    if ('cancellationPlanned' in r) check(r.cancellationPlanned === true && r.status === 'confirmed');
    register(r.reservationId);
    check(dayIds.has(r.dayId) && visits.has(r.visitId) && !booked.has(r.visitId),
      'Choose an activity in this trip without another reservation.');
    booked.add(r.visitId);
    check(['confirmed', 'canceled'].includes(r.status));
    check(typeof r.providerReference === 'string' && r.providerReference.length <= 200);
    check(Array.isArray(r.attendeeIds) && r.attendeeIds.length && new Set(r.attendeeIds).size === r.attendeeIds.length
      && r.attendeeIds.every(id => people.has(id)), 'Keep at least one attendee from this trip.');
    midnight(r.date);
    check(clock(r.time) && typeof r.timeZone === 'string' && r.timeZone && !/^[+-]/.test(r.timeZone));
    new Intl.DateTimeFormat('en', { timeZone: r.timeZone });
    if (r.deadline !== '') {
      check(typeof r.deadline === 'string' && r.deadline.length === 16 && r.deadline[10] === 'T'
        && clock(r.deadline.slice(11)) && r.deadline <= r.date + 'T' + r.time,
      'Choose a cancellation deadline no later than the confirmed time.');
      midnight(r.deadline.slice(0, 10));
    }
    check([r.amountMinor, r.depositMinor, r.penaltyMinor, r.feeMinor].every(validAmount)
      && r.depositMinor <= r.amountMinor && (r.status === 'canceled' || !r.feeMinor),
    'Check the deposit, total and actual cancellation fee.');
    check(Array.isArray(r.paymentIds) && new Set(r.paymentIds).size === r.paymentIds.length
      && r.paymentIds.every(id => targets.get(id) === r.visitId), 'Choose payments for this reservation only.');
    check(Array.isArray(r.refunds));
    const refunded = new Map();
    for (const refund of r.refunds) {
      requireFields(refund, ['refundId', 'expenseId', 'date', 'amountMinor']);
      register(refund.refundId);
      midnight(refund.date);
      const payment = payments.get(refund.expenseId);
      const total = (refunded.get(refund.expenseId) ?? 0) + refund.amountMinor;
      check(payment && targets.get(refund.expenseId) === r.visitId && refund.date >= payment.date
        && validAmount(refund.amountMinor) && refund.amountMinor > 0 && total <= payment.amountMinor,
      'Keep refunds linked to the original payment and within its paid amount and date.');
      refunded.set(refund.expenseId, total);
    }
  }
}

// Keep the source payment and each refund separate. Cumulative rounding assigns
// every minor unit of the net amount to an original budget owner exactly once.
export function netExpenses(trip) {
  if (!trip.reservations?.length) return trip.expenses;
  const credits = new Map();
  for (const record of trip.reservations) {
    for (const r of record.refunds) credits.set(r.expenseId, (credits.get(r.expenseId) ?? 0) + r.amountMinor);
  }
  return trip.expenses.map(e => {
    const credit = credits.get(e.expenseId);
    if (!credit) return e;
    const net = { ...e, amountMinor: e.amountMinor - credit };
    if (e.allocations) {
      let gross = 0, allocated = 0;
      net.allocations = e.allocations.map(part => {
        gross += part.amountMinor;
        const through = Number(BigInt(gross) * BigInt(net.amountMinor) / BigInt(e.amountMinor));
        const amountMinor = through - allocated;
        allocated = through;
        return { ...part, amountMinor };
      });
    }
    return net;
  });
}
