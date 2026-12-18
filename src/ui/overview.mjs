import { preparation } from '../domain/checklist.mjs';
import { button, el, money } from './controls.mjs';
import { editTask } from './checklist.mjs';
import { editReservation } from './reservations.mjs';
import { visitForm } from './visits.mjs';

// The timer points only at the current document. It cannot keep a previous
// trip or a signed-out workspace alive, and never reloads data from storage.
let timer;
function tick() {
  document.getElementById('trip-overview')?.dispatchEvent(new Event('minute'));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

function listShortcut(label, count, id) {
  if (count < 2) return;
  const link = button(label + ' · ' + count, () => {
    const details = document.getElementById(id);
    details.open = true;
    const summary = details.querySelector('summary');
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: 'center' });
  }, 'quiet');
  link.setAttribute('aria-controls', id);
  return link;
}

function item(section, id, title, action, open, list) {
  const box = el('div');
  const value = el('strong');
  const note = el('small');
  value.id = 'overview-' + id;
  note.id = value.id + '-note';
  const edit = button(action, open, 'quiet');
  edit.setAttribute('aria-describedby', value.id + ' ' + note.id);
  edit.setAttribute('aria-haspopup', 'dialog');
  const controls = el('div');
  controls.append(edit);
  if (list) controls.append(list);
  box.append(el('h3', title), value, note, controls);
  section.append(box);
  return (text, detail, actionable = true) => {
    value.textContent = value.title = text;
    note.textContent = detail;
    if (!actionable && document.activeElement === edit) {
      value.tabIndex = -1;
      value.focus({ preventScroll: true });
    }
    edit.hidden = !actionable;
  };
}

function when(entry) {
  if (!entry.due) return 'Deadline unknown';
  const time = entry.due.replace('T', ' ') + ' ' + entry.zone;
  return entry.problem ? 'Check local time · ' + time : time;
}

function stopTime(stop) {
  return [stop.date || 'Date unknown', stop.time || 'Time unknown',
    stop.zone || 'Zone unknown', stop.problem === 'clock' && 'Check local time'].filter(Boolean).join(' · ');
}

export function renderOverview(trip, summary, { save, index, editBudget }) {
  const section = el('section', null, 'panel trip-overview');
  section.id = 'trip-overview';
  const heading = el('h2', 'Trip overview');
  heading.id = 'overview-heading';
  heading.tabIndex = -1;
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading);
  let current = summary.at();
  const updateStop = item(section, 'stop', 'Next stop', 'Open stop', () => {
    const { offset, visitId } = current.stop;
    const day = trip.days[offset];
    visitForm(trip, day, save, day.visits.find(visit => visit.visitId === visitId));
  });
  const updateBudget = item(section, 'budget', 'Budget left', 'Edit budget', editBudget);
  const updateBooking = item(section, 'deadline', 'Cancellation', 'Review booking', () => {
    const record = trip.reservations.find(entry => entry.reservationId === current.nextDeadline.reservationId);
    editReservation(trip, record, next => save(next, index));
  }, listShortcut('All bookings', current.bookingCount, 'trip-bookings'));
  const updateTask = item(section, 'tasks', 'Preparation', 'Review task', () => {
    const { taskId, reservationId } = current.task;
    const task = preparation(trip).find(entry => entry.taskId === taskId && entry.reservationId === reservationId);
    editTask(trip, next => save(next, index), task);
  }, listShortcut('All tasks', current.taskCount, 'trip-preparation'));

  const { plan, completed } = summary;
  const amount = value => money(value, trip.currency);
  const budget = plan.remainingMinor == null ? 'No budget set' : amount(plan.remainingMinor);
  const projection = plan.incomplete ? 'Missing prices · projection unknown' :
    plan.projectedRemainingMinor == null ? 'Estimated total · ' + amount(plan.forecastMinor)
      : 'Projected left · ' + amount(plan.projectedRemainingMinor);
  const paid = trip.currency ? 'Paid · ' + amount(plan.paidMinor) : 'Currency unknown';
  updateBudget(budget, completed || !trip.currency ? paid : paid + '\n' + projection);

  function render() {
    const { stop, uncertainStops, nextDeadline, bookingCount, pastBookings, unknownBookings,
      task, overdue, taskCount, unknownTasks } = current;
    if (!stop) updateStop(completed ? 'Trip complete' : 'No upcoming stops', '', false);
    else {
      const extra = uncertainStops && !stop.problem ? '\nUnconfirmed times · ' + uncertainStops : '';
      const prefix = stop.scheduledDay == null ? '' : 'Day ' + (stop.scheduledDay + 1) + ' · ';
      updateStop(prefix + stop.name, stopTime(stop) + extra);
    }
    clearTimeout(timer);
    if (completed) {
      updateBooking('Trip complete', '', false);
      updateTask('Trip complete', '', false);
      return;
    }
    if (!nextDeadline) updateBooking('No active bookings', '', false);
    else {
      const label = nextDeadline.problem ? 'Check deadline' : pastBookings === bookingCount ? 'Deadline passed' : 'Cancel by';
      const otherUnknown = unknownBookings - (nextDeadline.problem ? 1 : 0);
      const more = otherUnknown > 0 ? '\nUnknown · ' + otherUnknown : '';
      updateBooking(label + ' · ' + nextDeadline.name, when(nextDeadline) + more);
    }
    const message = overdue ? overdue + ' overdue' : unknownTasks ? 'Check deadlines' : 'No overdue tasks';
    const otherUnknown = unknownTasks - (task?.problem ? 1 : 0);
    const unknown = otherUnknown > 0 ? '\nUnknown · ' + otherUnknown : '';
    updateTask(message, task ? when(task) + unknown : 'All clear', taskCount > 0);
    if (stop || nextDeadline || task) timer = setTimeout(tick, 60000 - Date.now() % 60000);
  }
  section.addEventListener('minute', () => {
    current = summary.at();
    render();
  });
  render();
  return section;
}
