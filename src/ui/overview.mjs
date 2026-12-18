import { calendarDate, t } from '../i18n/language.mjs';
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
  if (!entry.due) return t('Deadline unknown');
  const time = calendarDate(entry.due).replace('T', ' ') + ' ' + entry.zone;
  return entry.problem ? t('Check local time · ') + time : time;
}

function stopTime(stop) {
  return [calendarDate(stop.date) || t('Date unknown'), stop.time || t('Time unknown'),
    stop.zone || t('Zone unknown'), stop.problem === 'clock' && t('Check local time')].filter(Boolean).join(' · ');
}

export function renderOverview(trip, summary, { save, index, editBudget }) {
  const section = el('section', null, 'panel trip-overview');
  section.id = 'trip-overview';
  const heading = el('h2', t('Trip overview'));
  heading.id = 'overview-heading';
  heading.tabIndex = -1;
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading);
  let current = summary.at();
  const updateStop = item(section, 'stop', t('Next stop'), t('Open stop'), () => {
    const { offset, visitId } = current.stop;
    const day = trip.days[offset];
    visitForm(trip, day, save, day.visits.find(visit => visit.visitId === visitId));
  });
  const updateBudget = item(section, 'budget', t('Budget left'), t('Edit budget'), editBudget);
  const updateBooking = item(section, 'deadline', t('Cancellation'), t('Review booking'), () => {
    const record = trip.reservations.find(entry => entry.reservationId === current.nextDeadline.reservationId);
    editReservation(trip, record, next => save(next, index));
  }, listShortcut(t('All bookings'), current.bookingCount, 'trip-bookings'));
  const updateTask = item(section, 'tasks', t('Preparation'), t('Review task'), () => {
    const { taskId, reservationId } = current.task;
    const task = preparation(trip).find(entry => entry.taskId === taskId && entry.reservationId === reservationId);
    editTask(trip, next => save(next, index), task);
  }, listShortcut(t('All tasks'), current.taskCount, 'trip-preparation'));

  const { plan, completed } = summary;
  const amount = value => money(value, trip.currency);
  const budget = plan.remainingMinor == null ? t('No budget set') : amount(plan.remainingMinor);
  const projection = plan.incomplete ? t('Missing prices · projection unknown') :
    plan.projectedRemainingMinor == null ? t('Estimated total · ') + amount(plan.forecastMinor)
      : t('Projected left · ') + amount(plan.projectedRemainingMinor);
  const paid = trip.currency ? t('Paid · ') + amount(plan.paidMinor) : t('Currency unknown');
  updateBudget(budget, completed || !trip.currency ? paid : paid + '\n' + projection);

  function render() {
    const { stop, uncertainStops, nextDeadline, bookingCount, pastBookings, unknownBookings,
      task, overdue, taskCount, unknownTasks } = current;
    if (!stop) updateStop(completed ? t('Trip complete') : t('No upcoming stops'), '', false);
    else {
      const extra = uncertainStops && !stop.problem ? '\n' + t('Unconfirmed times · ') + uncertainStops : '';
      const prefix = stop.scheduledDay == null ? '' : t('Day ') + (stop.scheduledDay + 1) + ' · ';
      updateStop(prefix + stop.name, stopTime(stop) + extra);
    }
    clearTimeout(timer);
    if (completed) {
      updateBooking(t('Trip complete'), '', false);
      updateTask(t('Trip complete'), '', false);
      return;
    }
    if (!nextDeadline) updateBooking(t('No active bookings'), '', false);
    else {
      const label = nextDeadline.problem ? t('Check deadline') : pastBookings === bookingCount ? t('Deadline passed') : t('Cancel by');
      const otherUnknown = unknownBookings - (nextDeadline.problem ? 1 : 0);
      const more = otherUnknown > 0 ? '\n' + t('Unknown · ') + otherUnknown : '';
      updateBooking(label + ' · ' + nextDeadline.name, when(nextDeadline) + more);
    }
    const message = overdue ? t('{0} overdue', overdue) : unknownTasks ? t('Check deadlines') : t('No overdue tasks');
    const otherUnknown = unknownTasks - (task?.problem ? 1 : 0);
    const unknown = otherUnknown > 0 ? '\n' + t('Unknown · ') + otherUnknown : '';
    updateTask(message, task ? when(task) + unknown : t('All clear'), taskCount > 0);
    if (stop || nextDeadline || task) timer = setTimeout(tick, 60000 - Date.now() % 60000);
  }
  section.addEventListener('minute', () => {
    current = summary.at();
    render();
  });
  render();
  return section;
}
