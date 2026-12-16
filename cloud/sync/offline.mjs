// Per-origin opt-in on a personal device. Never cache the API response, session,
// attachments, ledger, private notes, or arbitrary pending request bodies.
const storageKey = 'travel-planner:single-day:v1';
const dayMs = 86400000;
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const text = value => typeof value === 'string' && value.length <= 300;
const counter = n => Number.isSafeInteger(n) && n >= 0;
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function check(ok) {
  if (!ok) throw new TypeError('The offline copy is unavailable.');
}

function version({ currentVersionId, revision, routeRevision, factsRevision }) {
  check(id(currentVersionId) && [revision, routeRevision, factsRevision].every(counter));
  return { revision, routeRevision, factsRevision, currentVersionId };
}

function project({ scope, role, trip }, dayId) {
  const { tripId, title } = trip;
  check(id(tripId) && text(title) && typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope));
  check(['owner', 'editor', 'viewer'].includes(role));
  const selected = trip.days.find(day => day.dayId === dayId);
  check(id(dayId) && selected && date(selected.date) && counter(selected.offset));
  const visits = selected.visits.map(({ visitId, name, location = '', time = '', timeZone = '', fixed = false }) => {
    check(id(visitId) && [name, location, time, timeZone].every(text) && typeof fixed === 'boolean');
    return { visitId, name, location, time, timeZone, fixed };
  });
  const day = { dayId, offset: selected.offset, date: selected.date, visits };
  const ids = new Set(visits.map(v => v.visitId));
  const visitFacts = trip.visitFacts.filter(f => ids.has(f.visitId)).map(({ visitId, actualDate }) => {
    check(date(actualDate));
    return { visitId, actualDate };
  });
  return { scope, role, trip: { tripId, title, ...version(trip), days: [day], visitFacts } };
}

function allowed(pending, { trip, role }) {
  if (!pending || role === 'viewer' || !id(pending.key)) return null;
  const { type, visitId, actualDate } = pending.operation ?? {};
  if (type !== 'complete' || !date(actualDate) || !trip.days[0].visits.some(v => v.visitId === visitId)) return null;
  const base = version(trip);
  if (!Object.keys(base).every(k => pending.base?.[k] === base[k])) return null;
  return { key: pending.key, base, operation: { type, visitId, actualDate } };
}

export function offlineStore(storage, clock = Date.now) {
  function clear() {
    storage.removeItem(storageKey);
  }
  function read() {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      const { savedAt, dayId } = saved;
      const age = clock() - savedAt;
      check(counter(savedAt) && age >= 0 && age < dayMs);
      const snapshot = project(saved.snapshot, dayId);
      const pending = allowed(saved.pending, snapshot);
      check(JSON.stringify({ savedAt, dayId, snapshot, pending }) === raw);
      return { savedAt, dayId, snapshot, pending, ageMinutes: Math.floor(age / 60000) };
    } catch {
      clear();
      return null;
    }
  }
  function save(input, dayId) {
    check(!read()?.pending);
    const snapshot = project(input, dayId);
    storage.setItem(storageKey, JSON.stringify({ savedAt: clock(), dayId, snapshot, pending: null }));
  }
  return {
    clear, read, save,
    refresh(input) {
      const previous = read();
      if (!previous) return;
      if (previous.snapshot.scope !== input.scope || previous.snapshot.trip.tripId !== input.trip.tripId) return clear();
      if (previous.pending || input.trip.revision < previous.snapshot.trip.revision) return;
      if (!input.trip.days.some(day => day.dayId === previous.dayId)) return clear();
      save(input, previous.dayId);
    },
    queue(input, scope, acknowledgedKey) {
      const current = read();
      if (!current || current.snapshot.scope !== scope) return;
      const { savedAt, dayId, snapshot } = current;
      if (current.pending && current.pending.key !== (input?.key ?? acknowledgedKey)) return;
      const pending = allowed(input, snapshot);
      if (input && !pending) return;
      storage.setItem(storageKey, JSON.stringify({ savedAt, dayId, snapshot, pending }));
    },
  };
}
