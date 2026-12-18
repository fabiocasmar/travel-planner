import { domainTranslator } from '../src/i18n/domain.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { emptyShortlist, validateShortlist } from '../src/domain/shortlist.mjs';
import { approveEstimate, emptyScenarios, scenarioTrip, validateScenarios } from '../src/domain/scenarios.mjs';
import { insertTrip } from './library.mjs';

function check(valid) {
  if (!valid) throw new TypeError('Invalid comparison.');
}

function sameRevision(current, requested) {
  if (current !== requested) throw new Error('Comparison or trip changed. Reopen the trip.');
}

function write(tx, ref, value) {
  const next = { ...value, revision: crypto.randomUUID() };
  if (Buffer.byteLength(JSON.stringify(next)) > 800000) throw new TypeError('Comparison too large.');
  tx.set(ref, next);
  return { value: next };
}

// Private research stays outside trip parts, the shared view and trip exports.
// A new comparison revision never advances the itinerary's independent revision.
export function createOptions({ db, access, ownerUid }) {
  return async function options({ uid, token }, input) {
    if (uid !== ownerUid) throw new Error('Trip access denied.');
    const { operation, tripId, tripRevision, list, sourceRevision } = input;
    const fields = {
      loadShortlist: [], saveShortlist: ['list'], loadScenarios: [],
      saveScenarios: ['list', ...(Object.hasOwn(input, 'sourceRevision') ? ['sourceRevision'] : [])],
      approve: ['revision', 'approval'],
      promote: ['revision', 'scenarioId', ...(Object.hasOwn(input, 'language') ? ['language'] : [])],
    };
    check(input.action === 'options' && typeof operation === 'string' && Object.hasOwn(fields, operation));
    requireFields(input, ['action', 'operation', 'tripId', 'tripRevision', ...fields[operation]]);
    if (Object.hasOwn(input, 'language')) check(input.language === 'en' || input.language === 'es');
    validateId(tripId);
    check(Number.isSafeInteger(tripRevision) && tripRevision > 0);
    if (Object.hasOwn(input, 'sourceRevision')) validateId(sourceRevision);
    const shortlist = operation === 'loadShortlist' || operation === 'saveShortlist';
    const validate = shortlist ? validateShortlist : validateScenarios;
    if (Object.hasOwn(input, 'list')) check(validate(list).tripId === tripId);

    return access.withTrip(token, tripId, 'owner', async ({ tx, trip, uid: verified, role }) => {
      if (verified !== ownerUid || role !== 'owner') throw new Error('Trip access denied.');
      sameRevision((await tx.get(trip)).get('revision'), tripRevision);
      const collection = trip.collection('ownerOptions');
      const ref = collection.doc(shortlist ? 'shortlist' : 'scenarios');
      const saved = await tx.get(ref);
      const current = saved.exists ? validate(saved.data()) : (shortlist ? emptyShortlist : emptyScenarios)(tripId);
      check(current.tripId === tripId);
      if (operation === 'loadShortlist' || operation === 'loadScenarios') return { value: current };

      sameRevision(current.revision, list ? list.revision : input.revision);
      if (shortlist) return write(tx, ref, list);
      if (sourceRevision) {
        const source = await tx.get(collection.doc('shortlist'));
        sameRevision(source.get('revision'), sourceRevision);
      }

      // Approve or promote only saved data. Promotion writes the new private
      // itinerary and selection in a single transaction, even across retries.
      if (operation === 'approve') return write(tx, ref, approveEstimate(current, input.approval));
      if (operation === 'promote') {
        const id = validateId(input.scenarioId);
        const chosen = current.scenarios.find(item => item.scenarioId === id);
        check(chosen);
        const value = await insertTrip({ db, tx, uid }, scenarioTrip(chosen, domainTranslator(input.language)));
        write(tx, ref, { ...current, selected: value.selectedScenario });
        return { value };
      }
      return write(tx, ref, validateScenarios({ ...list, selected: current.selected }));
    });
  };
}
