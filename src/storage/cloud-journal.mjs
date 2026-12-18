import { request } from './cloud.mjs';

const target = ({ tripId, revision }) => ({ action: 'journal', tripId, tripRevision: revision });
export const readJournal = trip => request(target(trip));
export const writeJournal = (trip, revision, change) => request({ ...target(trip), revision, change });
