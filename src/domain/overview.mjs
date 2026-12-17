import { preparation } from './checklist.mjs';
import { forecast } from './forecast.mjs';
import { localClock } from './recovery.mjs';
import { calendarClock, dayRules, tripLegs } from './routes.mjs';
import { planningOf } from './trips.mjs';
import { upcomingVisits } from './visits.mjs';

const minute = 60000;
const byTime = (left, right) => left.instant - right.instant;

// Build once per trip revision. Only the clock moves between renders.
// The overview never copies payment notes, provider references or task titles.
export function tripOverview(trip) {
  const clocks = new Map();
  function timing(date, time, zone) {
    if (!date) return { problem: 'date' };
    if (!time) return { problem: 'time' };
    if (!zone) return { problem: 'zone' };
    const key = date + '/' + zone;
    if (!clocks.has(key)) clocks.set(key, calendarClock(date, zone));
    const offset = clocks.get(key).at(time);
    if (offset === null) return { problem: 'clock' };
    return { instant: Date.parse(date + 'T00:00:00Z') + offset * minute };
  }
  const deadline = (due, zone) => ({
    due, zone, ...timing(due?.slice(0, 10), due?.slice(11), zone),
  });

  const completed = planningOf(trip).stage === 'Completed';
  const stops = [], flexible = [];
  if (!completed) {
    for (const day of trip.days) {
      if (!day.visits.length) continue;
      const fallback = dayRules(trip, day).timeZone;
      for (const { name, visitId, time, timeZone } of upcomingVisits(trip, day)) {
        const zone = timeZone || fallback;
        const stop = { name, visitId, offset: day.offset, date: day.date, time, zone, ...timing(day.date, time, zone) };
        (stop.problem ? flexible : stops).push(stop);
      }
    }
  }
  stops.sort(byTime);

  const visits = new Map(trip.days.flatMap(day => day.visits).map(visit => [visit.visitId, visit.name]));
  for (const visit of trip.pendingVisits ?? []) visits.set(visit.visitId, visit.name);
  const bookings = [], unknownBookings = [];
  for (const record of trip.reservations ?? []) {
    if (record.status !== 'confirmed') continue;
    const { reservationId } = record;
    const booking = { reservationId, name: visits.get(record.visitId),
      ...deadline(record.deadline, record.timeZone) };
    (booking.problem ? unknownBookings : bookings).push(booking);
  }
  bookings.sort(byTime);

  const tasks = [], unknown = [];
  for (const task of preparation(trip)) {
    if (task.status !== 'open') continue;
    const { taskId, reservationId } = task;
    const item = { taskId, reservationId, ...deadline(task.due, task.zone) };
    (item.problem ? unknown : tasks).push(item);
  }
  tasks.sort(byTime);

  const legs = trip.currency ? tripLegs(trip) : [];
  const plan = forecast(trip, { legs });
  return {
    legs, plan, completed,
    at(now = Date.now()) {
      const current = Math.floor(now / minute) * minute;
      const today = new Map();
      const possible = flexible.filter(({ date, zone }) => {
        if (!date) return true;
        if (!today.has(zone)) today.set(zone, localClock(now, zone || undefined).date);
        return date >= today.get(zone);
      });
      // Prefer a known start among stops on the same day. An earlier
      // flexible day still needs attention before jumping to a later day.
      const timed = stops.find(stop => stop.instant >= current);
      const next = timed && (!possible.length || timed.date <= possible[0].date) ? timed : possible[0];
      const nextDeadline = bookings.find(item => item.instant >= current) ?? unknownBookings[0] ?? bookings.at(-1) ?? null;
      return {
        stop: next ?? null, uncertainStops: possible.length,
        nextDeadline,
        bookingCount: bookings.length + unknownBookings.length,
        unknownBookings: unknownBookings.length,
        pastBookings: bookings.filter(item => item.instant < current).length,
        task: tasks[0] ?? unknown[0] ?? null, taskCount: tasks.length + unknown.length,
        overdue: tasks.filter(item => item.instant < current).length, unknownTasks: unknown.length,
      };
    },
  };
}
