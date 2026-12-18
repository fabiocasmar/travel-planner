// One ephemeral cache per collection, never shared between pages. Keep the
// previous snapshot immutable until an authorized refresh succeeds.
export function collectionCache(action, name) {
  let current, pending, epoch = 0, writes = 0;
  function cancelRead() {
    ++writes;
  }
  function reset() {
    ++epoch;
    current = pending = undefined;
  }
  async function load(request, version) {
    const { stamp, rows = new Map() } = current ?? {};
    const body = { action };
    if (stamp && rows.size <= 4000) {
      body.manifest = { stamp, revisions: [...rows].map(([id, row]) => [id, row.revision]) };
    }
    let response, start;
    do {
      start = writes;
      response = await request(body);
      if (epoch !== version) throw new Error('Data changed during refresh. Reopen the planner.');
      // A private write may have committed after the server read. Keep all
      // callers on the same promise and retry from the last accepted view.
    } while (start !== writes);
    const next = response.replace === false ? new Map(rows) : new Map();
    for (const id of response.removed ?? []) next.delete(id);
    for (const row of response[name]) next.set(row.tripId ?? row.key, row);
    current = { stamp: response.stamp, rows: next };
    return { ...response, [name]: structuredClone([...next.values()]) };
  }
  return { reset, cancelRead, async read(request) {
    const version = epoch;
    pending ??= load(request, version).finally(() => {
      if (version === epoch) pending = undefined;
    });
    return pending;
  } };
}

export const library = collectionCache('list', 'trips');
export const preferences = collectionCache('private', 'entries');
export const privateValues = new Map();
let session = 0;
export const pageSession = () => session;

export function clearCollections() {
  ++session;
  library.reset();
  preferences.reset();
  privateValues.clear();
}

// An already dispatched read may predate a write. Do this synchronously
// before resolving the write so a subsequent navigation sees its effects.
export function saved(body) {
  if (body.action === 'delete' || body.action === 'restoreTrash') {
    library.cancelRead();
    preferences.cancelRead();
  } else if (['save', 'duplicate', 'restoreItinerary'].includes(body.action)
      || (body.action === 'poll' && body.input?.op === 'apply') || (body.action === 'options' && ['promote', 'branch'].includes(body.operation))) {
    library.cancelRead();
  } else if (body.action === 'putPrivate') {
    preferences.cancelRead();
  }
}
