// Read side of the shared storage interface. Persistent operations belong to T08.
export function createMemoryStorage() {
  return {
    async listTrips() { return []; },
  };
}
