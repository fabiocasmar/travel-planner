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
  if (!response.ok) throw Object.assign(new Error('Shared request failed.'), {
    status: response.status, retryAfter: response.headers.get('Retry-After'),
  });
  return response.json();
}

function change(before, after) {
  if (!before) return '';
  if (after.routeRevision !== before.routeRevision) return 'Route changed';
  if (after.factsRevision !== before.factsRevision) return 'Visit record changed';
  return after.revision !== before.revision ? 'Shared records changed' : '';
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
  request = syncRequest, canReplay = () => true, onChange = () => {}, onConfirmed = () => {}, onPending = () => {}, onExit = () => {},
} = {}) {
  const lifetime = new AbortController();
  let channel, retryTimer, failures = 0, retryAt = 0, paused = false, started = false;
  let state = { phase: 'loading', pending: null, change: '' };
  const update = patch => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const rpc = (action, input, signal = lifetime.signal) => request(action, { scope: state.scope, input }, signal);
  function stop(reason, phase = reason) {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    channel?.abort();
    clearTimeout(retryTimer);
    const previous = state.scope;
    state = {};
    update({ phase });
    return onExit(reason, previous);
  }
  function accept(result) {
    const { scope, trip, role } = result;
    const snapshot = { scope, trip, role, features: result.features ?? [] };
    const pending = state.pending;
    const difference = change(state.trip, trip);
    update({ ...snapshot, phase: 'confirmed', pending: null, change: difference || state.change });
    if (pending) onPending(null, scope, pending.key);
    onConfirmed(snapshot);
  }

  async function listen(signal) {
    try {
      while (!signal.aborted) {
        const hint = await rpc('watch', { revision: state.trip.revision, role: state.role }, signal);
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

  function failure(error) {
    if (denied(error)) return stop('denied');
    if (rejected(error)) {
      const hadWrite = state.pending !== null;
      if (hadWrite) onPending(null, state.scope, state.pending.key);
      update({ pending: null, phase: error.status === 409 ? 'conflict' : 'rejected' });
      // A definitely rejected write leaves its draft for comparison. Never
      // silently rebase or automatically submit against a different revision.
      if (hadWrite) void synchronize();
      return;
    }
    retryAt = Date.now() + retryDelay(error, failures++);
    update({ phase: state.pending ? 'pending' : 'offline' });
    void synchronize();
  }

  async function synchronize() {
    if (lifetime.signal.aborted || paused) return;
    clearTimeout(retryTimer);
    const remaining = retryAt - Date.now();
    if (remaining > 0) {
      // Retry and online events must respect the same server deadline.
      retryTimer = setTimeout(synchronize, Math.min(maxBackoff, remaining));
      return;
    }
    retryAt = 0;
    channel?.abort();
    channel = new AbortController();
    const { signal } = channel;
    try {
      if (state.pending && !canReplay(state.pending, state.scope)) {
        update({ phase: 'loading', trip: undefined, pending: null, change: 'Offline copy expired or removed. Review the latest trip.' });
      }
      const result = state.pending ? await rpc('apply', state.pending, signal) : await rpc('load', undefined, signal);
      if (signal.aborted) return;
      accept(result);
      void listen(signal);
    } catch (error) {
      if (!signal.aborted) failure(error);
    }
  }

  async function auxiliary(action, input) {
    if (!state.scope || lifetime.signal.aborted) throw new Error('Reopen this trip.');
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
      update({ ...snapshot, pending, phase: pending ? 'pending' : snapshot ? 'offline' : 'loading' });
      return synchronize();
    },
    retry() {
      paused = false;
      return synchronize();
    },
    disconnected() {
      if (lifetime.signal.aborted) return;
      paused = true;
      channel?.abort();
      clearTimeout(retryTimer);
      update({ phase: state.pending ? 'pending' : 'offline' });
    },
    apply(operation, base = baseOf(state.trip)) {
      if (!state.trip || state.role === 'viewer' || state.pending || lifetime.signal.aborted) {
        throw new Error('Wait for a writable trip.');
      }
      const pending = structuredClone({ key: crypto.randomUUID(), base, operation });
      update({ pending, phase: 'pending' });
      onPending(structuredClone(pending), state.scope);
      return synchronize();
    },
    preview: proposal => auxiliary('preview', proposal),
    delay: (base, query) => auxiliary('delay', { base, query }),
    extension: (name, input) => auxiliary('extension', { name, input }),
    close: () => stop('closed'),
    async signOut() {
      const { scope } = state;
      // Purge local data even if the host is unreachable. Wait for both
      // operations before telling the traveler the session has ended.
      const ending = Promise.resolve().then(() => stop('signedOut', 'signingOut'));
      const [, result] = await Promise.all([ending, request('signOut', { scope })]);
      if (result?.ended !== true) throw new Error('Sign-out unconfirmed.');
      update({ phase: 'signedOut' });
    },
  };
}
