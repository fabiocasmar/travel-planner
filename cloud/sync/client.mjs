// One authenticated trip per client. A request stays immutable through retries,
// including the case where a commit succeeds but the connection drops.
export function baseOf({ revision, currentVersionId, routeRevision, factsRevision }) {
  return { revision, currentVersionId, routeRevision, factsRevision };
}

export async function syncRequest(action, { input, scope } = {}, signal) {
  const response = await fetch('/shared/api', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, input, scope }),
  });
  if (!response.ok) {
    const assistant = response.status === 409 && action === 'extension' && input?.name === 'remoteMcp';
    const detail = [409, 422].includes(response.status) ? await response.json().catch(() => null) : null;
    throw Object.assign(new Error('Shared request failed.'), {
      status: response.status, retryAfter: response.headers.get('Retry-After'),
      protectedDetails: response.status === 422 && detail?.reason === 'protected',
      uncommitted: detail?.reason === 'uncommitted',
      ...(assistant && ['consent', 'revision'].includes(detail?.reason) && { assistantConflict: detail.reason }),
    });
  }
  return response.json();
}

export const changeMessages = Object.freeze({
  route: 'Route changed',
  visit: 'Visit record changed',
  records: 'Shared records changed',
  viewer: 'You now have view-only access. Your queued change was not retried. Check the latest plan.',
  expired: 'Offline copy expired or removed. Review the latest trip.',
});

function change(before, after) {
  if (!before) return '';
  if (after.routeRevision !== before.routeRevision) return changeMessages.route;
  if (after.factsRevision !== before.factsRevision) return changeMessages.visit;
  return after.revision !== before.revision ? changeMessages.records : '';
}

const denied = error => [401, 403].includes(error?.status);

// A timeout may arrive after a commit. Neither it nor a temporary rate
// limit establishes that the server rejected an edit or a saved day.
export function rejected(error) {
  const status = error?.status;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

const maxBackoff = 30000;
const maxServerWait = 5 * 60000;

export function retryDelay(error, failures = 0) {
  const hint = error?.retryAfter;
  let delay = 0;
  if (/^\d+$/.test(hint)) delay = Number(hint) * 1000;
  else if (hint) {
    const date = new Date(hint);
    if (Number.isFinite(date.getTime()) && date.toUTCString() === hint) delay = date.getTime() - Date.now();
  }
  return Math.max(Math.min(maxServerWait, delay), Math.min(maxBackoff, 1000 * 2 ** failures));
}

export function createSyncClient({
  readSavedDay = () => undefined,
  request = syncRequest, canReplay = () => true, onChange = () => {}, onConfirmed = () => {}, onPending = () => {}, onExit = () => {},
} = {}) {
  const lifetime = new AbortController();
  let channel, retryTimer, failures = 0, retryAt = 0;
  let disconnected = false, hidden = false, started = false;
  let state = { phase: 'loading', pending: null, change: '' };
  const update = patch => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const rpc = (action, input, signal = lifetime.signal) => request(action, { scope: state.scope, input }, signal);
  function cancel() {
    channel?.abort();
    channel = undefined;
    clearTimeout(retryTimer);
  }
  function offline() {
    if (state.phase === 'refreshFailed') return;
    const day = state.refreshing && !hidden && readSavedDay(state);
    update({ ...(day && { trip: day }), showSavedDay: Boolean(day), phase: state.pending ? 'pending' : 'offline' });
  }
  function stop(reason, phase = reason) {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    cancel();
    const previous = state.scope;
    state = {};
    update({ phase });
    return onExit(reason, previous);
  }
  function accept(result, discarded = false) {
    const { scope, trip, role } = result;
    const snapshot = { scope, trip, role, features: result.features ?? [],
      ...(result.continuity && { continuity: result.continuity }),
      traveler: result.traveler, travelerVersion: result.travelerVersion };
    const pending = state.pending;
    // A resume read cannot acknowledge a write. With read-only access even
    // retrying is forbidden, and the outcome of an earlier attempt is unknown.
    const keepPending = state.refreshing && Boolean(pending) && !discarded;
    if (keepPending && role === 'viewer') {
      update({ ...snapshot, refreshing: false, showSavedDay: false, phase: 'confirmed', skippedEdit: true, pending: null,
        change: changeMessages.viewer });
      onPending(null, scope, pending.key);
      onConfirmed(snapshot);
      return;
    }
    const changeLabel = discarded ? changeMessages.expired
      : change(state.trip, trip) || state.change;
    update({ ...snapshot, refreshing: false, showSavedDay: false, change: changeLabel, skippedEdit: false,
      phase: keepPending ? 'pending' : 'confirmed', pending: keepPending ? pending : null });
    if (keepPending) return;
    if (pending) onPending(null, scope, pending.key);
    onConfirmed(snapshot);
  }

  async function listen(signal) {
    try {
      while (!signal.aborted) {
        const hint = await rpc('watch', { revision: state.trip.revision, role: state.role,
          ...(state.travelerVersion && { travelerVersion: state.travelerVersion }) }, signal);
        if (signal.aborted) return;
        // A successful reload alone does not mean the listener recovered.
        failures = 0;
        if (hint.changed) {
          const next = await rpc('load', undefined, signal);
          if (!signal.aborted) accept(next);
        }
      }
    } catch (error) {
      if (!signal.aborted) failure(error);
    }
  }

  function failure(error, snapshot) {
    cancel();
    if (denied(error)) return stop('denied');
    if (rejected(error)) {
      // A failed authorization read says nothing about an interrupted edit.
      if (state.refreshing) return update({ phase: 'refreshFailed', showSavedDay: false });
      const hadWrite = state.pending !== null;
      if (hadWrite) onPending(null, state.scope, state.pending.key);
      update({ pending: null, phase: error.status === 409 ? 'conflict' : 'rejected',
        protectedDetails: error.protectedDetails === true });
      // A definitely rejected write leaves its draft for comparison. Never
      // silently rebase or automatically submit against a different revision.
      // Reuse the scoped read when a replay conflicts on resume. A watch
      // against its revision will detect any more recent changes.
      if (hadWrite) void synchronize(snapshot);
      return;
    }
    retryAt = Date.now() + retryDelay(error, failures++);
    offline();
    void synchronize();
  }

  async function synchronize(snapshot) {
    if (lifetime.signal.aborted || !started || disconnected || hidden || channel) return;
    clearTimeout(retryTimer);
    const remaining = retryAt - Date.now();
    if (remaining > 0) {
      // Retry and online events must respect the same server deadline.
      retryTimer = setTimeout(synchronize, Math.min(maxBackoff, remaining));
      return;
    }
    retryAt = 0;
    channel = new AbortController();
    const { signal } = channel;
    try {
      // Never start with an edit after a hidden interval. The server checks
      // the original scope first, even when an earlier commit lost its reply.
      let discarded = Boolean(!snapshot && !state.refreshing && state.pending
        && !canReplay(state.pending, state.scope));
      if (discarded) {
        // The stored completion disappeared during backoff. Mask the
        // outgoing view without detaching its owner panels or inputs.
        update({ refreshing: true, showSavedDay: false, phase: 'loading' });
      }
      if (state.refreshing) {
        if (!state.pending && state.phase !== 'loading') update({ phase: 'loading' });
        snapshot = await rpc('load', undefined, signal);
        if (signal.aborted) return;
        if (state.scope && state.scope !== snapshot.scope) return stop('denied');
      }
      if (snapshot && state.pending && !discarded) discarded = !canReplay(state.pending, state.scope);
      // Publish an authorized snapshot and retire its discarded edit in
      // one transition. A transient empty trip would detach owner panels.
      if (snapshot) accept(snapshot, discarded);
      if (signal.aborted) return;
      if (!snapshot || state.pending) {
        if (state.pending?.operation.type === 'expense' && state.pending.operation.offlineInput) {
          // Never submit if the current server review differs from what was
          // approved offline. Keep the reviewed request across lost replies.
          const { offlineInput, ...approved } = state.pending.operation;
          const { operation } = await rpc('reviewExpense', offlineInput, signal);
          if (signal.aborted) return;
          const { review, ...verified } = operation;
          if (!review || JSON.stringify(approved) !== JSON.stringify(verified)) {
            throw Object.assign(new Error('Payment changed.'), { status: 409 });
          }
          update({ pending: { ...state.pending, operation } });
        }
        const result = state.pending ? await rpc('apply', state.pending, signal) : await rpc('load', undefined, signal);
        if (signal.aborted) return;
        accept(result);
      }
      void listen(signal);
    } catch (error) {
      if (!signal.aborted) failure(error, snapshot);
    }
  }

  function connected() {
    disconnected = false;
    if (state.phase !== 'refreshFailed') return synchronize();
  }

  function refreshTrip() {
    // A stale preview has no write to replay. Stop the old watch and
    // verify this session before offering new consent or payment choices.
    if (lifetime.signal.aborted || hidden || state.refreshing || state.pending || !state.scope) return;
    cancel();
    update({ refreshing: true, showSavedDay: false, phase: 'loading' });
    return synchronize();
  }

  async function auxiliary(action, input) {
    if (!state.scope || state.refreshing || lifetime.signal.aborted) throw new Error('Reopen this trip.');
    try {
      const result = await rpc(action, input);
      if (lifetime.signal.aborted) throw new Error('Session ended.');
      return result;
    } catch (error) {
      if (denied(error)) stop('denied');
      throw error;
    }
  }

  return {
    start({ snapshot, pending = null, wait = 0 } = {}) {
      if (started || lifetime.signal.aborted || (pending && !snapshot?.scope)) throw new Error('Invalid sync state.');
      started = true;
      retryAt = Date.now() + Math.min(maxServerWait, wait);
      update({ ...snapshot, pending, refreshing: hidden, phase: pending ? 'pending' : snapshot ? 'offline' : 'loading' });
      return synchronize();
    },
    setHidden(value) {
      if (lifetime.signal.aborted || hidden === value) return;
      hidden = value;
      // Only a deliberate retry may leave a rejected access check.
      if (state.phase === 'refreshFailed') return;
      if (!hidden) {
        if (started && (disconnected || retryAt > Date.now())) offline();
        return synchronize();
      }
      cancel();
      const phase = disconnected || retryAt ? 'offline' : 'loading';
      if (started) update({ refreshing: true, showSavedDay: false, phase: state.pending ? 'pending' : phase });
    },
    connected,
    retry() {
      // Only a deliberate retry can interrupt an active read or write.
      // Keep the request key and any outstanding server deadline.
      if (state.refreshing || state.phase === 'pending' || state.phase === 'offline') cancel();
      if (state.phase === 'refreshFailed') update({ phase: 'loading' });
      return connected();
    },
    disconnected() {
      if (lifetime.signal.aborted) return;
      disconnected = true;
      cancel();
      offline();
    },
    hideSavedDay() {
      if (!lifetime.signal.aborted && state.showSavedDay) update({ showSavedDay: false });
    },
    apply(operation, base = baseOf(state.trip)) {
      if (!state.trip || (state.refreshing && !state.showSavedDay)
          || state.role === 'viewer' || state.pending || lifetime.signal.aborted) {
        throw new Error('Wait for a writable trip.');
      }
      if (state.trip.offlineDay && (operation.type !== 'complete'
          || !readSavedDay(state)?.days[0].visits.some(visit => visit.visitId === operation.visitId))) {
        throw new Error('Only visits on the saved day can be completed offline.');
      }
      const pending = structuredClone({ key: crypto.randomUUID(), base, operation });
      if (!state.refreshing) cancel();
      update({ pending, phase: 'pending' });
      onPending(structuredClone(pending), state.scope);
      return synchronize();
    },
    poll: input => auxiliary('poll', input),
    history: input => auxiliary('history', input),
    preview: proposal => auxiliary('preview', proposal),
    reviewSchedule: input => auxiliary('reviewSchedule', input),
    reviewExpense: input => auxiliary('reviewExpense', input),
    refreshTrip,
    refreshExpense: refreshTrip,
    delay: (base, query) => auxiliary('delay', { base, query }),
    extension: (name, input) => auxiliary('extension', { name, input }),
    close: () => stop('closed'),
    async signOut() {
      const { scope } = state;
      // Purge local data even if the host is unreachable. Wait for both
      // operations before telling the traveler the session has ended.
      const ending = (async () => stop('signedOut', 'signingOut'))();
      const [, result] = await Promise.all([ending, request('signOut', { scope })]);
      if (result?.ended !== true) throw new Error('Sign-out unconfirmed.');
      update({ phase: 'signedOut' });
    },
  };
}
