import { endDateFor } from './trips.mjs';
import { requireFields, requiredText, validateId } from './validation.mjs';

export const maxEntries = 64;
export const maxReflection = 2000;

// ISO 3166-1 alpha-2 assignments, checked against UN M49 and IANA.
// Browser and server validation must agree even without localized names.
const countries = new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ
EC EE EG EH ER ES ET
FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU
ID IE IL IM IN IO IQ IR IS IT
JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ
OM
PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA
RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
UA UG UM US UY UZ
VA VC VE VG VI VN VU
WF WS
YE YT
ZA ZM ZW`.split(/\s+/));
export const assignedCountry = code => countries.has(code);

// The previous display-name check also recognized these alternate,
// obsolete and non-country codes. Keep existing records recoverable
// without allowing a new assignment or counting them in statistics.
const legacy = new Set('AC AN BU CP CQ CS DD DG DY EA EU EZ FX HV IC NH QO RH SU TA TP UK UN VD XA XB XK YD YU ZR'.split(' '));

export function emptyJournal(tripId) {
  return { tripId: validateId(tripId), revision: null, entries: [] };
}

function check(value) {
  if (!value) throw new TypeError('Check the journal entry and try again.');
}

function validateEntry(entry, preserveCountry) {
  requireFields(entry, ['entryId', 'date', 'reflection', 'favorite', 'country', 'visitId']);
  validateId(entry.entryId);
  endDateFor(entry.date, 1);
  check(typeof entry.favorite === 'boolean' && typeof entry.country === 'string');
  if (entry.country && !assignedCountry(entry.country) && !(preserveCountry && legacy.has(entry.country))) {
    throw new TypeError('Use a recognized two-letter country or region code, or leave it blank.');
  }
  if (entry.visitId !== null) validateId(entry.visitId);
  else check(!entry.favorite && !entry.country);
  if (!entry.favorite || entry.reflection !== '') requiredText(entry.reflection, maxReflection);
}

// Journal storage is separate from trip parts and backup validation.
// A removed visit must not make the owner's other entries unreadable.
export function validateJournal(journal) {
  requireFields(journal, ['tripId', 'revision', 'entries']);
  validateId(journal.tripId);
  if (journal.revision !== null) validateId(journal.revision);
  check(Array.isArray(journal.entries) && journal.entries.length <= maxEntries);
  check(journal.revision !== null || journal.entries.length === 0);
  const seen = new Set();
  for (const entry of journal.entries) {
    validateEntry(entry, true);
    check(!seen.has(entry.entryId));
    seen.add(entry.entryId);
  }
  return journal;
}

export function changeJournal(trip, current, change) {
  check(validateJournal(current).tripId === trip.tripId);
  const remove = change.type === 'delete';
  requireFields(change, ['type', remove ? 'entryId' : 'entry']);
  check(['add', 'edit', 'unlink', 'delete'].includes(change.type));
  const entries = [...current.entries];
  const id = validateId(remove ? change.entryId : change.entry.entryId);
  const index = entries.findIndex(entry => entry.entryId === id);
  check((index < 0) === (change.type === 'add'));
  if (remove) entries.splice(index, 1);
  else {
    const entry = structuredClone(change.entry);
    const previous = entries[index];
    const retained = previous && previous.visitId === entry.visitId && previous.date === entry.date;
    validateEntry(entry, retained && previous.country === entry.country);
    // Older forms could send an implicit unlink when a visit moved.
    // Only an explicit unlink may convert a linked entry to a reflection.
    check((change.type === 'unlink') === Boolean(previous?.visitId && entry.visitId === null));
    if (entry.visitId && !retained && !trip.visitFacts?.some(fact =>
      fact.visitId === entry.visitId && fact.actualDate === entry.date)) {
      throw new TypeError('Choose a confirmed visit and its actual date.');
    }
    if (assignedCountry(entry.country) && entries.some(other => other.entryId !== entry.entryId
      && other.visitId === entry.visitId && other.date === entry.date
      && assignedCountry(other.country) && other.country !== entry.country)) {
      throw new TypeError('Another entry lists a different country or region for this visit. Check the entries first.');
    }
    if (index >= 0) entries[index] = entry;
    else entries.push(entry);
  }
  // Keep a fresh revision even for an empty book. An old editor cannot
  // recreate a deleted entry or insert an obsolete first entry.
  return validateJournal({ tripId: trip.tripId, revision: crypto.randomUUID(), entries });
}
