// Counters are private to this page. Only byte counts and outcome flags enter here.
const empty = () => ({ requests: 0, pending: 0, sent: 0, received: 0, failures: 0, timeouts: 0 });

export function createUsage() {
  let totals = empty();
  const changes = new EventTarget();
  const notify = () => changes.dispatchEvent(new Event('change'));
  return {
    snapshot: () => ({ ...totals }),
    subscribe(render) {
      changes.addEventListener('change', render);
      return () => changes.removeEventListener('change', render);
    },
    reset() {
      totals = empty();
      notify();
    },
    begin(sent) {
      const interval = totals;
      interval.requests++;
      interval.pending++;
      interval.sent += sent;
      notify();
      return ({ received, failed, timedOut }) => {
        // Reset must not let a late completion change the next interval.
        if (interval !== totals) return;
        interval.pending--;
        interval.received += received;
        if (failed) interval.failures++;
        if (timedOut) interval.timeouts++;
        notify();
      };
    },
  };
}
