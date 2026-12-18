import { buildAlternative, validateSelection } from '../src/domain/alternatives.mjs';
import { readSharedPlan } from './plans.mjs';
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

// Ownership of the selected trip does not imply access to its competitors.
// Check the full set before reading their private scenario documents.
async function branch(scope, selection) {
  const { db, tx, trip, uid } = scope;
  const winner = validateSelection(selection);
  check(winner.tripId === trip.id);
  const sources = new Map();
  for (const id of new Set(selection.choices.map(ref => ref.tripId))) {
    const ref = db.collection('trips').doc(id);
    const access = db.collection('tripAccess').doc(id);
    const [marker, registry, member] = await tx.getAll(ref, access, access.collection('members').doc(uid));
    if (marker.get('tripId') !== id || registry.get('ownerUid') !== uid || member.get('role') !== 'owner') {
      throw new Error('Trip access denied.');
    }
    sources.set(id, { trip: { tripId: id, revision: marker.get('revision') } });
  }
  for (const [id, source] of sources) {
    if (selection.choices.some(ref => ref.tripId === id && ref.scenarioId)) {
      source.list = (await tx.get(db.collection('trips').doc(id).collection('ownerOptions').doc('scenarios'))).data();
    }
  }
  if (!winner.scenarioId) sources.get(trip.id).trip = (await readSharedPlan(scope)).value;
  const copy = buildAlternative(selection, sources);
  return { value: await insertTrip(scope, copy, { requireUnused: true }) };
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
      approve: ['revision', 'approval'], promote: ['revision', 'scenarioId'], branch: ['selection'],
    };
    check(input.action === 'options' && typeof operation === 'string' && Object.hasOwn(fields, operation));
    requireFields(input, ['action', 'operation', 'tripId', 'tripRevision', ...fields[operation]]);
    validateId(tripId);
    check(Number.isSafeInteger(tripRevision) && tripRevision > 0);
    if (Object.hasOwn(input, 'sourceRevision')) validateId(sourceRevision);
    const shortlist = operation === 'loadShortlist' || operation === 'saveShortlist';
    const validate = shortlist ? validateShortlist : validateScenarios;
    if (Object.hasOwn(input, 'list')) check(validate(list).tripId === tripId);

    return access.withTrip(token, tripId, 'owner', async scope => {
      const { tx, trip, uid: verified, role } = scope;
      if (verified !== ownerUid || role !== 'owner') throw new Error('Trip access denied.');
      sameRevision((await tx.get(trip)).get('revision'), tripRevision);
      if (operation === 'branch') return branch(scope, input.selection);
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
        const value = await insertTrip({ db, tx, uid }, scenarioTrip(chosen));
        write(tx, ref, { ...current, selected: value.selectedScenario });
        return { value };
      }
      return write(tx, ref, validateScenarios({ ...list, selected: current.selected }));
    });
  };
}
