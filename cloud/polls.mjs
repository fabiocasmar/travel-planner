// One current decision per trip. The private registry is deleted with the
// trip and excluded from Trash, backups, public markers and offline days.
import { publicLabel } from '../src/domain/copy-template.mjs';
import { addVisit, updateTrip } from '../src/domain/trips.mjs';
import { requireFields, requiredText, validateId } from '../src/domain/validation.mjs';
import { readGuestPermissions } from './access.mjs';
import { readSharedPlan, submitRevision, writeSharedPlan } from './plans.mjs';
import { checkTrip, digest } from './records.mjs';
import { approvalScheduleAllowed } from './shared-itinerary.mjs';

const ownerOnly = ['open', 'close', 'preview', 'apply'];
const kinds = ['activity', 'accommodation', 'destination'];
const limit = 12 * 1024;
const fingerprint = text => text.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
const index = (i, labels) => Number.isInteger(i) && i >= 0 && i < labels.length;
const positive = n => Number.isSafeInteger(n) && n > 0;

function check(ok) {
  if (!ok) throw new TypeError('Invalid poll.');
}

function current(ok) {
  if (!ok) throw new Error('Poll changed. Refresh before continuing.');
}

function allow(ok) {
  if (!ok) throw new Error('Trip access denied.');
}

// Only fresh public labels enter the decision. Never dereference an ID from
// the owner's private shortlist, itinerary, reservation or forecast.
export function publicChoices(values) {
  check(Array.isArray(values) && values.length >= 2 && values.length <= 8);
  const labels = values.map(value => {
    const text = requiredText(value, 80);
    check(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
    const plain = fingerprint(text);
    check(!/@|[a-z]+:\/\/|https?:|www\.|mailto:|(?<![\p{L}\p{N}])tel:|\b[\w-]+[.][a-z]{2,}\b/iu.test(plain)
      && plain.replace(/\D/g, '').length < 7);
    publicLabel(plain);
    return text;
  });
  check(new Set(labels.map(fingerprint)).size === labels.length);
  return labels;
}

export function leaders(counts) {
  const high = Math.max(...counts);
  return high > 0 ? counts.flatMap((count, i) => count === high ? [i] : []) : [];
}

function readPoll(raw) {
  if (raw === undefined) return null;
  check(typeof raw === 'string' && Buffer.byteLength(raw) <= limit);
  let value;
  try { value = JSON.parse(raw); } catch { throw new TypeError('Invalid poll.'); }
  const { id, labels, kind, status, ballots, counts, appliedRevision } = value;
  check(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) && kinds.includes(kind));
  publicChoices(labels);
  const fields = ['id', 'labels', 'kind', 'status'];
  if (status === 'open') {
    requireFields(value, [...fields, 'ballots']);
    check(ballots && typeof ballots === 'object' && !Array.isArray(ballots));
    for (const [key, vote] of Object.entries(ballots)) {
      check(/^[a-f0-9]{32}$/.test(key) && Array.isArray(vote) && vote.length === 2
        && index(vote[0], labels) && positive(vote[1]));
    }
  } else {
    check(status === 'closed' || status === 'applied');
    requireFields(value, [...fields, 'counts', ...(status === 'applied' ? ['appliedRevision'] : [])]);
    check(Array.isArray(counts) && counts.length === labels.length
      && counts.every(n => Number.isSafeInteger(n) && n >= 0));
    if (status === 'applied') check(positive(appliedRevision) && leaders(counts).length === 1);
  }
  return value;
}

function encode(poll) {
  const raw = JSON.stringify(poll);
  check(Buffer.byteLength(raw) <= limit);
  return raw;
}

// Membership creation is stable through role changes. Revocation followed
// by a new invitation creates a new slot and cannot resurrect an old vote.
async function tally(scope, registry, poll, input) {
  const { uid, tx, ownerUid } = scope;
  const counts = poll.labels.map(() => 0);
  if (input.op !== 'vote' && !Object.keys(poll.ballots).length) return { counts, mine: null, version: 0 };
  const active = {};
  let mine;
  const members = await tx.get(registry.collection('members').select('role', 'permissions'));
  for (const row of members.docs) {
    const role = row.get('role');
    if (row.id === ownerUid ? role !== 'owner' : !['editor', 'viewer'].includes(role)) continue;
    if (role !== 'owner') {
      try { readGuestPermissions(row.get('permissions')); } catch { continue; }
    }
    const { seconds, nanoseconds } = row.createTime;
    const slot = digest([poll.id, row.id, seconds, nanoseconds]).slice(0, 32);
    if (row.id === uid) mine = slot;
    if (poll.ballots[slot]) active[slot] = poll.ballots[slot];
  }
  allow(mine);
  let [choice = null, version = 0] = active[mine] ?? [];
  if (input.op === 'vote') {
    check(index(input.choice, poll.labels) && Number.isSafeInteger(input.version) && input.version >= 0);
    // A lost reply may be replayed until a later edit supersedes it.
    current(input.version === version || (input.version + 1 === version && input.choice === choice));
    if (input.choice !== choice) {
      choice = input.choice;
      active[mine] = [choice, ++version];
      tx.update(registry, { groupPoll: encode({ ...poll, ballots: active }) });
    }
  }
  for (const [selection] of Object.values(active)) counts[selection]++;
  return { counts, mine: choice, version };
}

function result(poll, personal) {
  const { id, kind, labels, status, appliedRevision } = poll;
  const counts = personal?.counts ?? poll.counts;
  return { poll: { id, kind, labels, status, counts, leaders: leaders(counts),
    ...(personal && { mine: personal.mine, version: personal.version }),
    ...(appliedRevision && { appliedRevision }) } };
}

function decide(scope, poll, input, trip) {
  current(poll?.status === 'closed' && input.id === poll.id && input.expectedRevision === trip.revision);
  const winners = leaders(poll.counts);
  current(winners.length === 1);
  const label = poll.labels[winners[0]];
  const { kind } = poll;
  let next, day = null;
  if (kind === 'destination') {
    check(input.dayId === null);
    if (trip.destinations.some(existing => fingerprint(existing) === fingerprint(label))) {
      return { preview: { kind, label, existing: true } };
    }
    next = updateTrip(trip, { destinations: [...trip.destinations, label] });
  } else {
    const prepared = trip.days.length ? trip : updateTrip(trip, { relativeDays: 1 });
    const selected = trip.days.length ? prepared.days.find(item => item.dayId === input.dayId) : prepared.days[0];
    check(selected && (trip.days.length || input.dayId === null));
    day = selected.offset + 1;
    next = addVisit(prepared, selected.dayId, { name: label });
    check(approvalScheduleAllowed(trip, next, new Set([selected.dayId]), { spending: true, reservations: true }));
  }
  next.revision++;
  checkTrip(next);
  const review = digest(['group-poll', scope.membershipVersion, poll.id, trip, label, input.dayId, day]);
  return { next, preview: { kind, label, day, review } };
}

async function apply(scope, input, contention) {
  const { uid, trip, tx, membershipVersion } = scope;
  check(input.confirmed === true);
  const receipt = trip.collection('requests').doc(digest([uid, validateId(input.key)]));
  const hash = digest([membershipVersion, input]);
  const previous = await tx.get(receipt);
  if (previous.exists) {
    current(previous.get('hash') === hash);
    return { revision: previous.get('revision'), replayed: true };
  }
  if (contention) throw contention;
  const poll = readPoll(scope.groupPoll);
  const before = await readSharedPlan(scope);
  const { next, preview } = decide(scope, poll, input, before.value);
  current(next && input.review === preview.review);
  const appliedGroupPoll = encode({ ...poll, status: 'applied', appliedRevision: next.revision });
  writeSharedPlan({ ...scope, appliedGroupPoll }, next, before, 'applyPoll');
  tx.create(receipt, { hash, revision: next.revision, versionId: next.currentVersionId });
  return { revision: next.revision, replayed: false };
}

async function change(scope, input, contention) {
  const { op } = input;
  const target = ['id', 'expectedRevision', 'dayId'];
  const fields = { load: [], open: ['previous', 'kind', 'labels', 'confirmed', 'key', 'expectedRevision'],
    vote: ['id', 'choice', 'version'], close: ['id'], preview: target, apply: [...target, 'confirmed', 'review', 'key'] };
  check(typeof op === 'string' && Object.hasOwn(fields, op));
  const replacing = op === 'open' && input.replaceInvalid === true;
  if (replacing) fields.open.push('replaceInvalid');
  requireFields(input, ['op', ...fields[op]]);
  if (op === 'apply') return apply(scope, input, contention);
  const registry = scope.db.collection('tripAccess').doc(scope.trip.id);
  let poll, unreadable = false;
  try {
    poll = readPoll(scope.groupPoll);
  } catch (error) {
    // Only a separately confirmed owner opening can replace invalid data.
    // All reads and ordinary operations still enforce the complete schema.
    if (!replacing || !(error instanceof TypeError)) throw error;
    unreadable = true;
  }
  if (op === 'open') {
    const { kind } = input;
    check(kinds.includes(kind) && input.confirmed === true);
    validateId(input.key);
    const labels = publicChoices(input.labels);
    const id = digest([scope.trip.id, scope.membershipVersion, input]);
    if (id !== poll?.id) {
      // The transaction may have retried after another session repaired
      // the poll. Never overwrite a readable decision, even a closed one.
      current(replacing === unreadable);
      current(input.expectedRevision === scope.tripRevision && poll?.status !== 'open' && input.previous === (poll?.id ?? null));
      poll = { id, kind, labels, status: 'open', ballots: {} };
      scope.tx.update(registry, { groupPoll: encode(poll) });
      return result(poll, { counts: labels.map(() => 0), mine: null, version: 0 });
    }
  }
  if (op === 'load' && !poll) return { poll: null };
  current(poll && (op === 'load' || op === 'open' || poll.id === input.id));
  if (op === 'preview') return decide(scope, poll, input, (await readSharedPlan(scope)).value).preview;
  if (op === 'vote') current(poll.status === 'open');
  if (poll.status !== 'open') return result(poll);
  const personal = await tally(scope, registry, poll, input);
  if (op !== 'close') return result(poll, personal);
  const { id, kind, labels } = poll;
  const closed = { id, kind, labels, status: 'closed', counts: personal.counts };
  scope.tx.update(registry, { groupPoll: encode(closed) });
  return result(closed);
}

export function groupPoll(access, { token, tripId, scope: expected, ownerUid }, body) {
  const input = structuredClone(body);
  check(input && typeof input.op === 'string');
  const read = input.op === 'load' || input.op === 'preview';
  const permission = read ? 'read' : input.op === 'vote' ? 'vote' : 'owner';
  const submit = contention => access.withTrip(token, tripId, contention ? 'read' : permission, scope => {
    if (ownerUid) allow(scope.uid === ownerUid && scope.role === 'owner');
    else allow(expected === digest([scope.uid, tripId, scope.membershipVersion]));
    if (ownerOnly.includes(input.op)) allow(scope.role === 'owner');
    const result = change(scope, input, contention);
    // Give the planner the authorized revision for a new decision without
    // reloading the itinerary or rebasing a reviewed outcome.
    if (input.op === 'load' && scope.role === 'owner') {
      return result.then(value => ({ ...value, tripRevision: scope.tripRevision }));
    }
    return result;
  });
  if (read) return submit();
  if (input.op === 'apply') return submitRevision(access, tripId, input.expectedRevision, submit, { verifyReceipt: true });
  // The shared host may wrap the adapter to restrict delegation. Both
  // surfaces keep the same withTrip function and must order votes and
  // closure together. Firestore still checks membership in each transaction.
  return submitRevision(access.withTrip, tripId, 'group-poll', submit);
}
