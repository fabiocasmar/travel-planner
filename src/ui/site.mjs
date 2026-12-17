import { createTripStorage } from '../storage/trips.mjs';
import { chatControls, disconnectChat } from './mcp.mjs';

// The standalone client has no hosted routes or sign-in code.
export const site = {
  mode: 'local',
  createTripStorage, chatControls, disconnectChat,
  saved: 'Saved locally',
  readError: 'Could not read local storage. Allow browser storage and reload to try again.',
  deletion: 'This removes the trip and its shortlist, scenarios, activities and expenses from this browser.',
  privateLocation: 'in this browser',
  cancellation: 'Cancellation planned locally.',
};
