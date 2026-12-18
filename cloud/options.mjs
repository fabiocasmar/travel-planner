import { buildAlternative, validateSelection } from '../src/domain/alternatives.mjs';
import { readSharedPlan } from './plans.mjs';
import { domainTranslator } from '../src/i18n/domain.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { emptyShortlist, validateShortlist } from '../src/domain/shortlist.mjs';
import { approveEstimate, emptyScenarios, scenarioTrip, validateScenarios } from '../src/domain/scenarios.mjs';
import { insertTrip, removedRevision } from './library.mjs';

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

// The pilot authenticates the owner even when a selected trip was
// removed. Only an owner-bound deletion counter can signal that loss.
// Other missing, foreign and inconsistent sources all fail identically.
async function verifiedSourceRevision({ db, tx, uid }, id) {
  const ref = db.collection('trips').doc(id);
  const registry = db.collection('tripAccess').doc(id);
  const [marker, record, member, removed] = await tx.getAll(ref, registry,
    registry.collection('members').doc(uid), removedRevision(db, uid, id));
  if (!marker.exists && !record.exists && !member.exists && removed.exists) {
    throw new Error('A saved plan changed or was removed. Reopen the comparison.');
  }
  if (marker.get('tripId') !== id || record.get('ownerUid') !== uid || member.get('role') !== 'owner') {
    throw new Error('Trip access denied.');
  }
  return marker.get('revision');
}

async function loadAlternative(scope, { tripId, tripRevision }) {
  sameRevision(await verifiedSourceRevision(scope, tripId), tripRevision);
  const trip = scope.db.collection('trips').doc(tripId);
  const { value } = await readSharedPlan({ tx: scope.tx, trip });
  const row = await scope.tx.get(trip.collection('ownerOptions').doc('scenarios'));
  const list = row.exists ? validateScenarios(row.data()) : emptyScenarios(tripId);
  check(list.tripId === tripId);
  return { value: { trip: value, list } };
}

// Check the full set before reading their private scenario documents.
async function branch(scope, { selection, tripId, tripRevision }, translate) {
  const { db, tx } = scope;
  const winner = validateSelection(selection);
  check(winner.tripId === tripId);
  sameRevision(winner.revision, tripRevision);
  const sources = new Map();
  for (const id of new Set(selection.choices.map(ref => ref.tripId))) {
    const revision = await verifiedSourceRevision(scope, id);
    sources.set(id, { trip: { tripId: id, revision } });
  }
  for (const [id, source] of sources) {
    if (selection.choices.some(ref => ref.tripId === id && ref.scenarioId)) {
      source.list = (await tx.get(db.collection('trips').doc(id).collection('ownerOptions').doc('scenarios'))).data();
    }
  }
  if (!winner.scenarioId) {
    const trip = db.collection('trips').doc(tripId);
    sources.get(tripId).trip = (await readSharedPlan({ tx, trip })).value;
  }
  const copy = buildAlternative(selection, sources, translate);
  return { value: await insertTrip(scope, copy, { requireUnused: true }) };
}

// Private research stays outside trip parts, the shared view and trip exports.
// A new comparison revision never advances the itinerary's independent revision.
export function createOptions({ db, access, ownerUid, pilotTripId }) {
  return async function options({ uid, token }, input) {
    if (uid !== ownerUid) throw new Error('Trip access denied.');
    const { operation, tripId, tripRevision, list, sourceRevision } = input;
    const languageField = Object.hasOwn(input, 'language') ? ['language'] : [];
    const fields = {
      loadShortlist: [], saveShortlist: ['list'], loadScenarios: [],
      saveScenarios: ['list', ...(Object.hasOwn(input, 'sourceRevision') ? ['sourceRevision'] : [])],
      approve: ['revision', 'approval'],
      promote: ['revision', 'scenarioId', ...languageField],
      branch: ['selection', ...languageField], loadAlternative: [],
    };
    check(input.action === 'options' && typeof operation === 'string' && Object.hasOwn(fields, operation));
    requireFields(input, ['action', 'operation', 'tripId', 'tripRevision', ...fields[operation]]);
    if (languageField.length) check(input.language === 'en' || input.language === 'es');
    const translate = domainTranslator(languageField.length ? input.language : 'en');
    validateId(tripId);
    check(Number.isSafeInteger(tripRevision) && tripRevision > 0);
    if (Object.hasOwn(input, 'sourceRevision')) validateId(sourceRevision);
    const shortlist = operation === 'loadShortlist' || operation === 'saveShortlist';
    const validate = shortlist ? validateShortlist : validateScenarios;
    if (Object.hasOwn(input, 'list')) check(validate(list).tripId === tripId);

    const comparison = operation === 'branch' || operation === 'loadAlternative';
    const anchor = comparison && pilotTripId ? pilotTripId : tripId;
    return access.withTrip(token, anchor, 'owner', async scope => {
      const { tx, trip, uid: verified, role } = scope;
      if (verified !== ownerUid || role !== 'owner') throw new Error('Trip access denied.');
      if (operation === 'branch') return branch(scope, input, translate);
      if (operation === 'loadAlternative') return loadAlternative(scope, input);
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
        const value = await insertTrip({ db, tx, uid }, scenarioTrip(chosen, translate));
        write(tx, ref, { ...current, selected: value.selectedScenario });
        return { value };
      }
      return write(tx, ref, validateScenarios({ ...list, selected: current.selected }));
    });
  };
}
