import { t } from '../i18n/language.mjs';
import { createTripStorage } from '../storage/trips.mjs';
import { chatControls, disconnectChat } from './mcp.mjs';

// The standalone client has no hosted routes or sign-in code.
export const site = {
  mode: 'local',
  createTripStorage, chatControls, disconnectChat,
  get saved() { return t('Saved locally'); },
  get readError() { return t('Could not read local storage. Allow browser storage and reload to try again.'); },
  get deletion() { return t('This removes the trip and its shortlist, scenarios, activities and expenses from this browser.'); },
  get journalDeletion() { return t('Deleting this trip also removes its journal. Trip backups exclude journal entries.'); },
  get privateLocation() { return t('in this browser'); },
  get cancellation() { return t('Cancellation planned locally.'); },
};
