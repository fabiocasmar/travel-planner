import { domainTranslator } from '../i18n/domain.mjs';
import { approveEstimate, emptyScenarios, scenarioTrip, validateScenarios } from '../domain/scenarios.mjs';
import { openDatabase, prepareTrip, scenariosKey, shortlistKey } from './trips.mjs';

// A promotion changes the selection and inserts an independent trip in the same
// transaction. Resolve the source from persisted data after both revision checks.
async function transact(tripId, tripRevision, draft, { promoteId, sourceRevision, approval, language } = {}) {
  const key = scenariosKey(tripId);
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['trips', 'metadata'], draft ? 'readwrite' : 'readonly');
      const trips = tx.objectStore('trips');
      const metadata = tx.objectStore('metadata');
      const parent = trips.get(tripId);
      const sequence = promoteId && metadata.get('revision');
      const source = sourceRevision && metadata.get(shortlistKey(tripId));
      const read = metadata.get(key);
      let result;
      read.onsuccess = () => {
        try {
          if (!parent.result || parent.result.revision !== tripRevision) {
            throw new Error('This trip changed or was removed. Reopen it and try again.');
          }
          if (source && source.result?.revision !== sourceRevision) {
            throw new Error('The shortlist changed elsewhere. Reopen the comparison and check the saved option.');
          }
          const current = validateScenarios(read.result ?? emptyScenarios(tripId));
          if (current.tripId !== tripId) throw new Error('These scenarios belong to another trip.');
          if (!draft) {
            result = current;
            return;
          }
          if (current.revision !== draft.revision) {
            throw new Error('Scenarios changed elsewhere. Reopen the comparison before saving.');
          }
          // Price checks expire even while an approval dialog is open. Read
          // the saved quote and recheck its terms immediately before writing.
          const validated = approval ? approveEstimate(current, approval) : draft;
          const next = { ...validated, selected: current.selected, revision: crypto.randomUUID() };
          if (promoteId) {
            const chosen = current.scenarios.find(s => s.scenarioId === promoteId);
            if (!chosen) throw new Error('Choose an active saved scenario.');
            const trip = prepareTrip(scenarioTrip(chosen, domainTranslator(language)), null);
            trip.revision = (sequence.result ?? 0) + 1;
            trips.add(trip);
            metadata.put(trip.revision, 'revision');
            next.scenarios = current.scenarios;
            next.selected = trip.selectedScenario;
            result = trip;
          } else {
            result = next;
          }
          metadata.put(validateScenarios(next), key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error('Could not save the scenarios. Check browser storage.'));
    });
  } finally {
    db.close();
  }
}

export function loadScenarios(tripId, tripRevision) {
  return transact(tripId, tripRevision);
}

export function saveScenarios(list, tripRevision, sourceRevision) {
  return transact(list.tripId, tripRevision, structuredClone(validateScenarios(list)), { sourceRevision });
}

export function promoteScenario(list, tripRevision, scenarioId, language) {
  if (!scenarioId) throw new Error('Choose a scenario.');
  return transact(list.tripId, tripRevision, structuredClone(validateScenarios(list)), { promoteId: scenarioId, language });
}

export function saveApprovedEstimate(list, tripRevision, approval) {
  if (!approval) throw new Error('Review a comparable quote first.');
  return transact(list.tripId, tripRevision, { revision: list.revision }, { approval: structuredClone(approval) });
}
