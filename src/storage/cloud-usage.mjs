// Counters are private to this page. Only byte counts and outcome flags enter here.
const empty = () => ({ requests: 0, sent: 0, received: 0, failures: 0, timeouts: 0 });

export function createUsage() {
  let totals = empty();
  let session = { pending: 0 };
  const changes = new EventTarget();
  const notify = () => changes.dispatchEvent(new Event('change'));
  return {
    snapshot: () => ({ ...totals, pending: session.pending }),
    subscribe(render) {
      changes.addEventListener('change', render);
      return () => changes.removeEventListener('change', render);
    },
    reset() {
      totals = empty();
      notify();
    },
    clearSession() {
      session = { pending: 0 };
      totals = empty();
      notify();
    },
    begin(sent) {
      const ownerSession = session;
      const interval = totals;
      interval.requests++;
      ownerSession.pending++;
      interval.sent += sent;
      notify();
      return ({ received, failed, timedOut }) => {
        // Pending spans counter resets. Sign-out retires the entire session.
        if (ownerSession !== session) return;
        ownerSession.pending--;
        if (interval === totals) {
          interval.received += received;
          if (failed) interval.failures++;
          if (timedOut) interval.timeouts++;
        }
        notify();
      };
    },
  };
}
