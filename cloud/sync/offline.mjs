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
  const visits = selected.visits.map(({ visitId, name, location = '', time = '', timeZone: visitZone = '', zone: inferred, fixed = false, lead }) => {
    check(id(visitId) && [name, location, time, visitZone].every(text) && typeof fixed === 'boolean');
    // Compare inferred clocks in the same form the timing cache restores.
    // The explicit stop clock is part of the original queued visit.
    const zone = !visitZone && advisoryZone(inferred);
    // Keep only the bounded duration of the approach. A saved day has
    // no current booking status, private origin, fare or transfer matrix.
    return { visitId, name, location, time, timeZone: visitZone, fixed, ...(zone && { zone }),
      ...(counter(lead) && lead <= 1440 && { lead }) };
  });
  const day = { dayId, offset: selected.offset, date: selected.date, visits };
  const zone = !visits.length && advisoryZone(selected.timeZone);
  if (zone) day.timeZone = zone;
  const ids = new Set(visits.map(v => v.visitId));
  const visitFacts = trip.visitFacts.filter(f => ids.has(f.visitId)).map(({ visitId, actualDate }) => {
    check(date(actualDate));
    return { visitId, actualDate };
  });
  return { scope, role, trip: { tripId, title, ...version(trip), days: [day], visitFacts,
    ...(trip.completed === true && { completed: true }) } };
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
  dropOrphanTiming(storage);
  function clear() {
    storage.removeItem(storageKey);
    dropTiming(storage, storageKey);
  }
  function read() {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) {
        dropTiming(storage, storageKey);
        return null;
      }
      const saved = JSON.parse(raw);
      const { savedAt, dayId } = saved;
      const age = clock() - savedAt;
      check(counter(savedAt) && age >= 0 && age < dayMs);
      const snapshot = project(saved.snapshot, dayId);
      const pending = allowed(saved.pending, snapshot);
      const value = { savedAt, dayId, snapshot, pending };
      check(!snapshot.trip.completed && JSON.stringify(value) === raw);
      addTiming(storage, value, storageKey);
      return { ...value, ageMinutes: Math.floor(age / 60000) };
    } catch {
      clear();
      return null;
    }
  }
  function save(input, dayId) {
    check(!read()?.pending);
    const snapshot = project(input, dayId);
    writeSelection(storage, { savedAt: clock(), dayId, snapshot, pending: null }, storageKey);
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
      writeSelection(storage, { savedAt, dayId, snapshot, pending }, storageKey);
    },
  };
}

// The multi-day reader uses a separate schema. A previous release must
// neither broaden its one-day selection nor reinterpret a queued request.
export const daysKey = 'travel-planner:selected-days:v2';
export const daysCache = 'travel-planner-reader-v2';
export const lifetime = dayMs;

function selected(input, ids) {
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= 14 && new Set(ids).size === ids.length);
  const rows = ids.map(dayId => project(input, dayId));
  const { scope, role, trip } = rows[0];
  const days = rows.map(row => row.trip.days[0]);
  const visitFacts = rows.flatMap(row => row.trip.visitFacts);
  const stops = days.flatMap(day => day.visits.map(v => v.visitId));
  check(new Set(stops).size === stops.length && new Set(days.map(d => d.date)).size === days.length);
  const { continuity } = input;
  if (continuity !== undefined) check(['editor', 'viewer'].includes(role)
    && typeof continuity === 'string' && /^[a-f0-9]{64}$/.test(continuity));
  // Read-only snapshots never authorize writes. Keep the original viewer
  // scope in the existing field so previous v2 readers can still open them.
  if (role === 'viewer') return { scope: continuity ?? scope, role, trip: { ...trip, days, visitFacts } };
  return { scope, role, trip: { ...trip, days, visitFacts }, ...(continuity && { continuity }) };
}

function batch(snapshot, key, entries) {
  const { role, trip } = snapshot;
  check(role !== 'viewer' && id(key) && Array.isArray(entries) && entries.length > 0 && entries.length <= 30);
  const done = new Set(trip.visitFacts.map(f => f.visitId));
  const completions = entries.map(({ visitId, actualDate }) => {
    check(date(actualDate) && !done.has(visitId) && trip.days.some(day => day.visits.some(v => v.visitId === visitId)));
    done.add(visitId);
    return { visitId, actualDate };
  });
  return { key, base: version(trip), operation: { type: 'completeOffline', completions } };
}

// Older readers reject extra fields in either visit queue. Keep trip
// completion, durations and inferred clocks in separate storage. A missing,
// mismatched or full cache cannot invalidate a visit.
// A previous cached reader may have removed the original record without
// knowing about timing entries. Clean both formats on the next launch.
function dropOrphanTiming(storage) {
  for (const slot of [storageKey, daysKey]) {
    try {
      if (storage.getItem(slot + ':approach') !== null && storage.getItem(slot) === null) dropTiming(storage, slot);
    } catch { /* A blocked store cannot be read or cleaned here. */ }
  }
}

function dropTiming(storage, key = daysKey) {
  try { storage.removeItem(key + ':approach'); } catch { /* Optional display estimates. */ }
}

function advisoryZone(value) {
  if (!value || typeof value !== 'string' || value.length > 100 || /^[+-]/.test(value)) return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return null; }
}

function canonical(value, estimates) {
  return JSON.stringify(value, (key, data) => {
    if (key === 'completed') return undefined;
    if (key === 'days') return data.map(({ timeZone, ...day }) => day);
    if (key !== 'visits') return data;
    // An explicit stop timeZone belongs to the original queue.
    return data.map(({ lead, zone, ...stop }) => {
      estimates?.push([lead ?? null, advisoryZone(zone)]);
      return stop;
    });
  });
}

function writeSelection(storage, value, slot = daysKey, previous) {
  const estimates = [];
  const record = canonical(value, estimates);
  // A timing-only repair must not rewrite the authoritative selection.
  if (record !== previous) storage.setItem(slot, record);
  const zones = value.snapshot.trip.days.map(day => day.visits.length ? null : advisoryZone(day.timeZone));
  const hasZones = zones.some(Boolean);
  const completed = value.snapshot.trip.completed === true;
  if (!completed && !hasZones && !estimates.some(([lead, inferred]) => lead !== null || inferred)) return dropTiming(storage, slot);
  try {
    storage.setItem(slot + ':approach', JSON.stringify({
      selection: value.selection ?? value.savedAt, revision: value.snapshot.trip.revision, estimates,
      ...(hasZones && { zones }), ...(completed && { completed }),
    }));
  } catch { dropTiming(storage, slot); }
}

function addTiming(storage, value, slot = daysKey) {
  try {
    const saved = JSON.parse(storage.getItem(slot + ':approach'));
    if (!saved || saved.selection !== (value.selection ?? value.savedAt)
        || saved.revision !== value.snapshot.trip.revision) return;
    const { days } = value.snapshot.trip;
    const visits = days.flatMap(day => day.visits);
    const { estimates, zones } = saved;
    if (!Array.isArray(estimates) || estimates.length !== visits.length || !estimates.every(row =>
      Array.isArray(row) && row.length === 2 && (row[1] === null || typeof row[1] === 'string')
      && (row[0] === null || (counter(row[0]) && row[0] <= 1440)))) return;
    if (saved.completed === true) value.snapshot.trip.completed = true;
    if (Array.isArray(zones) && zones.length === days.length) {
      days.forEach((day, i) => {
        const zone = !day.visits.length && advisoryZone(zones[i]);
        if (zone) day.timeZone = zone;
      });
    }
    visits.forEach((stop, i) => {
      const [lead, inferred] = estimates[i];
      const zone = advisoryZone(inferred);
      if (zone && !stop.timeZone) stop.zone = zone;
      if (lead !== null) stop.lead = lead;
    });
  } catch { /* An unavailable estimate must never block an existing queue. */ }
}

export function deviceDays(storage, clock = Date.now) {
  dropOrphanTiming(storage);
  const write = value => writeSelection(storage, value);
  // A second pair of timestamps leaves the serialized request and retry
  // key untouched. Never mark a different selection as recently observed.
  const checkKey = daysKey + ':clock';
  let observed;
  function lastTime(savedAt) {
    const stamp = JSON.parse(storage.getItem(checkKey) ?? 'null');
    return Math.max(savedAt, stamp?.[0] === savedAt && counter(stamp[1]) ? stamp[1] : savedAt,
      observed?.[0] === savedAt ? observed[1] : savedAt);
  }
  function clear() {
    observed = undefined;
    try {
      storage.removeItem(daysKey);
      storage.removeItem(checkKey);
    }
    finally { dropTiming(storage); dropReader(); }
  }
  let expiry;
  function read() {
    const raw = storage.getItem(daysKey);
    if (raw == null) {
      dropTiming(storage);
      return null;
    }
    // A selection written by another tab supersedes any earlier expiry.
    expiry = undefined;
    try {
      const data = JSON.parse(raw);
      const { selection, savedAt, sealed, conflict } = data;
      const now = clock();
      const elapsed = now - savedAt;
      const last = lastTime(savedAt);
      if (counter(savedAt) && elapsed >= dayMs) {
        expiry = !data.pending ? 'expired' : sealed ? 'expired-sealed' : 'expired-pending';
      }
      // Allow small clock corrections without moving the original expiry.
      if (counter(savedAt) && last - now > 300000) expiry = 'clock';
      check(id(selection) && counter(savedAt) && last - now <= 300000 && elapsed < dayMs);
      const snapshot = selected(data.snapshot, data.snapshot.trip.days.map(day => day.dayId));
      const pending = data.pending ? batch(snapshot, data.pending.key, data.pending.operation.completions) : null;
      check(typeof sealed === 'boolean' && typeof conflict === 'boolean' && (pending || (!sealed && !conflict)));
      const value = { selection, savedAt, snapshot, pending, sealed, conflict };
      if (['signin', 'different', 'elsewhere', 'permissions'].includes(data.paused)) value.paused = data.paused;
      check(!snapshot.trip.completed && JSON.stringify(value) === raw);
      addTiming(storage, value);
      if (now > last) {
        observed = [savedAt, now];
        // A quota error must not discard a pending visit. Keep the
        // observation in this reader and try to persist on a later read.
        try { storage.setItem(checkKey, JSON.stringify(observed)); } catch { /* Memory only. */ }
      }
      return value;
    } catch {
      clear();
      return null;
    }
  }
  return {
    read, clear: () => { expiry = undefined; clear(); }, expiry: () => expiry,
    refresh(input) {
      const current = read();
      if (!current || current.pending || current.paused) return;
      if (!sameMember(current, input) && !(input.role === 'viewer' && sameGrant(current, input))) return;
      const previous = current.snapshot.trip.revision;
      // A permission change or an older reader can leave lock flags or
      // timing out of date even when the trip revision has not advanced.
      if (input.trip.revision < previous) return;
      const snapshot = refreshed(current.snapshot.trip, input);
      const before = JSON.stringify(current.snapshot);
      if (snapshot && JSON.stringify(snapshot) === before) return;
      if (!this.replace(current, snapshot ? { ...current, snapshot } : null)) return 'changed';
      // A full timing cache can refuse the repair. Retry on a later load,
      // but only notify the reader if the visible projection changed.
      if (snapshot && input.trip.revision === previous && JSON.stringify(read()?.snapshot) === before) return;
      return snapshot ? 'ready' : snapshot === null ? 'removed' : 'unavailable';
    },
    discard(current) {
      check(current?.pending && this.replace(current, { ...current, pending: null, sealed: false, conflict: false }));
    },
    save(input, ids) {
      check(!storage.getItem(storageKey) && !read()?.pending);
      const snapshot = selected(input, ids);
      expiry = undefined;
      write({ selection: crypto.randomUUID(), savedAt: clock(), snapshot, pending: null, sealed: false, conflict: false });
    },
    confirm(visitId, actualDate, selection) {
      const current = read();
      check(current && current.paused !== 'different' && !current.sealed && !current.conflict && (!selection || current.selection === selection));
      const entries = current.pending?.operation.completions ?? [];
      const pending = batch(current.snapshot, current.pending?.key ?? crypto.randomUUID(), [...entries, { visitId, actualDate }]);
      write({ ...current, pending });
    },
    // Compare the full queue, not just its key. A second tab can append
    // another visit while the first tab is checking its connection.
    replace(expected, next) {
      // An advisory entry can disappear between sealing and the receipt.
      // Compare every authoritative field, including all queued operations.
      const previous = canonical(expected);
      if (canonical(read()) !== previous) return false;
      if (!next) clear();
      else writeSelection(storage, next, daysKey, previous);
      return true;
    },
  };
}

function sameMember({ snapshot }, result) {
  return result.scope === snapshot.scope && result.role === snapshot.role
    && result.trip?.tripId === snapshot.trip.tripId;
}

export function sameGrant({ snapshot }, result) {
  return ['editor', 'viewer'].includes(snapshot.role) && result.role === snapshot.role
    && snapshot.trip.tripId === result.trip?.tripId
    && result.continuity === (snapshot.continuity ?? snapshot.scope);
}

function refreshed(trip, live) {
  if (trip.days.some(day => !live.trip.days.some(next => day.dayId === next.dayId && day.date === next.date))) return null;
  // A real server value can exceed the device projection's bounds. Keep
  // unconfirmed operations for review, but settle a verified receipt.
  try { return selected(live, trip.days.map(day => day.dayId)); }
  catch { return undefined; }
}

// An overlapping edit needs manual correction. Compare each queued
// activity's saved day, slot and visible fields, not just its identifier.
// An uncertain server receipt must always retain its original key.
function reviewable(current, snapshot) {
  if (!snapshot || current.sealed) return false;
  const recorded = new Set(snapshot.trip.visitFacts.map(row => row.visitId));
  return current.pending.operation.completions.every(({ visitId }) => {
    if (recorded.has(visitId)) return false;
    const day = current.snapshot.trip.days.find(day => day.visits.some(row => row.visitId === visitId));
    const index = day.visits.findIndex(row => row.visitId === visitId);
    const latest = snapshot.trip.days.find(row => row.dayId === day.dayId);
    // Route durations and the route's default zone are advisory. A change
    // to an explicit stop time zone still blocks a fresh confirmation.
    const same = latest?.visits[index];
    return same && ['visitId', 'name', 'location', 'time', 'timeZone', 'fixed']
      .every(field => day.visits[index][field] === same[field]);
  });
}

// Serialize each local read/compare/write with appends in other tabs.
// Network requests never hold the lock. Node 22 has no browser lock API.
function locked(action) {
  if (typeof window === 'undefined' && !globalThis.navigator?.locks) return Promise.resolve().then(action);
  return navigator.locks.request(daysKey, action);
}

// The load checks live scope before any write. Replaying a sealed request
// after a lost reply is safe because the server checks its receipt before
// comparing the base. Never retry a different payload under the same key.
export async function reconcileDays(store, request, hosted = false, inspectOnly = false, review = {}) {
  let current = store.read();
  if (!current) return 'absent';
  const { scope, trip } = current.snapshot;
  const replace = next => locked(() => store.replace(current, next));
  const revoke = () => locked(() => {
    const latest = store.read();
    if (latest?.selection !== current.selection) return 'changed';
    store.clear();
    return latest.sealed ? 'denied-sealed' : 'denied';
  });
  async function pause(reason) {
    if (hosted) {
      // A 401 can mean cookie expiry or a revoked active membership.
      // Probe only the saved scope, without switching the user's trip.
      try {
        const response = await fetch('/planner/api', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Planner-Access': 'saved-days' },
          body: JSON.stringify({ action: 'savedAccess', tripId: trip.tripId, scope, role: current.snapshot.role,
            continuity: current.snapshot.continuity }),
          signal: AbortSignal.timeout(8000),
        });
        if (response.status === 403) return revoke();
        if (response.status === 409) reason = 'permissions';
        else if (response.ok && (await response.json()).selected === false) reason = 'elsewhere';
        else if (reason !== 'different') reason = 'signin';
      } catch { /* Never infer matching accounts from an unreachable probe. */ }
    }
    return locked(() => {
      const latest = store.read();
      if (latest?.selection !== current.selection) return 'changed';
      if (['different', 'permissions', 'elsewhere'].includes(latest.paused) && reason === 'signin') reason = latest.paused;
      return store.replace(latest, { ...latest, paused: reason }) ? reason : 'changed';
    });
  }
  const conflict = async () => await replace({ ...current, conflict: true }) ? 'conflict' : 'changed';
  let checked = false, applying = false;
  try {
    let result = await request('load', {}, AbortSignal.timeout(8000));
    checked = true;
    if (result.trip?.tripId !== trip.tripId) return pause('different');
    const updated = !sameMember(current, result);
    if (updated && (!hosted || !sameGrant(current, result))) return revoke();
    if (current.paused) {
      const resumed = { ...current };
      delete resumed.paused;
      if (!await replace(resumed)) return 'changed';
      current = resumed;
    }
    // Normal retries use their original receipt. A grant change or prior
    // ambiguous rejection can prevent replay. In that case a fresh scoped
    // read proves the outcome only if every visit and date already match.
    const recorded = live => current.pending.operation.completions.every(entry =>
      live.trip.visitFacts.some(f => f.visitId === entry.visitId && f.actualDate === entry.actualDate));
    const settled = current.sealed && (updated || current.conflict) && recorded(result);
    if (inspectOnly && !updated && !settled) return 'ready';
    if (review.approved && !current.conflict) return 'changed';
    if (current.pending && !settled) {
      let sealed = { ...current, sealed: true };
      if (updated || current.conflict || (!current.sealed && JSON.stringify(version(trip)) !== JSON.stringify(version(result.trip)))) {
        const snapshot = refreshed(trip, result);
        if (!reviewable(current, snapshot)) return conflict();
        const offer = { selection: current.selection, scope: result.scope, key: current.pending.key, ...version(result.trip),
          completions: current.pending.operation.completions };
        if (!current.conflict || JSON.stringify(review.approved) !== JSON.stringify(offer)) {
          review.offer = offer;
          return conflict();
        }
        // Only a second, explicit confirmation matching this fresh read
        // can create a new immutable batch on the reviewed revision.
        const pending = batch(snapshot, crypto.randomUUID(), offer.completions);
        sealed = { ...sealed, snapshot, pending, conflict: false };
      }
      if (!await replace(sealed)) return 'changed';
      current = sealed;
      applying = true;
      result = await request('apply', { scope: current.snapshot.scope, input: current.pending }, AbortSignal.timeout(20000));
      applying = false;
      if (!sameMember(current, result)) return revoke();
      if (!recorded(result)) return conflict();
    }
    if (result.trip.revision < trip.revision) return 'waiting';
    const snapshot = refreshed(trip, result);
    if (!snapshot) {
      if (!await replace(null)) return 'changed';
      if (snapshot === undefined) return current.pending ? 'confirmed-unavailable' : 'unavailable';
      return current.pending ? 'confirmed-removed' : 'removed';
    }
    if (!await replace({ ...current, snapshot, pending: null, sealed: false, conflict: false })) return 'changed';
    return current.pending ? 'confirmed' : 'ready';
  } catch (error) {
    // Only a verified same-account pause permits a disconnected read.
    // A different trip with no identity proof remains hidden.
    if (!checked && !error?.status && hosted && ['elsewhere', 'permissions'].includes(current.paused)) return 'offline-saved';
    if (error?.status === 401) return pause('signin');
    if (error?.status === 403) return hosted ? pause('signin') : revoke();
    if (applying && error?.uncommitted === true && [409, 422].includes(error.status)) {
      // A status alone is ambiguous. Never unseal a collision, a failed
      // read or a request that may already have a matching receipt.
      return await replace({ ...current, sealed: false, conflict: true }) ? 'conflict' : 'changed';
    }
    if (current.pending && [400, 409, 422].includes(error?.status)) return conflict();
    return current.paused ?? (current.pending ? 'waiting' : 'unchecked');
  }
}

function dropReader() {
  try { void globalThis.caches?.delete(daysCache).catch(() => {}); }
  catch { /* The reader contains only public code and no trip data. */ }
}

// Prompt only for an explicit exit. A revoked session or a logout in
// another tab must still clear the browser without a second prompt.
export function confirmSavedSignOut(t) {
  let raw, saved;
  try {
    raw = localStorage.getItem(daysKey);
    saved = JSON.parse(raw);
  } catch { return true; } // Unavailable storage must not prevent sign-out.
  if (!saved?.pending) return true;
  const message = saved.sealed
    ? t('Sign out and remove the saved days? Sent visits may already be saved on the trip. Check before recording them again.')
    : t('Sign out and remove the saved days? This discards unsent visits.');
  if (!window.confirm(message)) return false;
  // Another tab may have added a stop or received a response during the prompt.
  try { if (raw === localStorage.getItem(daysKey)) return true; }
  catch { return true; }
  window.alert(t('Still signed in. Saved visits changed in another tab. Review them and sign out again.'));
  return false;
}

export function forgetDeviceDays() {
  try {
    localStorage.removeItem(daysKey);
    dropTiming(localStorage);
    localStorage.removeItem(daysKey + ':clock');
  } catch { /* Sign-out still needs to reach the host. */ }
  dropReader();
}

// A confirmation covers the exact selection and queue shown. An edit in
// another tab while the prompt is open requires a fresh decision.
export function removalControl(saved, store, label, done, refresh) {
  const box = document.createElement('span');
  const button = key => {
    const control = label('button', key);
    control.type = 'button';
    return control;
  };
  const remove = button('Remove saved days');
  const erase = async control => {
    control.disabled = true;
    try {
      const apply = () => store.replace(saved, null);
      const removed = navigator.locks ? await navigator.locks.request(daysKey, apply) : apply();
      if (removed) return done();
    } catch { /* Show the latest state if removal could not be verified. */ }
    refresh();
  };
  remove.onclick = () => {
    if (!saved.pending) return erase(remove);
    const confirm = button('Confirm removal');
    const cancel = button('Cancel');
    confirm.onclick = () => {
      cancel.disabled = true;
      void erase(confirm);
    };
    cancel.onclick = () => {
      box.replaceChildren(remove);
      remove.focus();
    };
    box.replaceChildren(label('span', 'Removing this copy discards unsent visits. A sent request may already be saved.'),
      cancel, confirm);
    confirm.focus();
  };
  box.append(remove);
  return box;
}
