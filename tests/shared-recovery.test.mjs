import { test } from 'node:test';
import { createMemoryTripStorage } from '../src/storage/trips.mjs';
import { runRecoveryContract } from './shared-recovery.mjs';

test('local recovery contract restores routes and retains later actuals', async () => {
  const db = createMemoryTripStorage();
  await runRecoveryContract(trip => db.saveTrip(trip, trip.revision || null));
});
