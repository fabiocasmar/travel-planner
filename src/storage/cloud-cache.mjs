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
