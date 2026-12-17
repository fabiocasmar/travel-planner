// Server-only storage for opaque pilot cookies. The host verifies the Firebase
// identity and trip membership independently of this short-lived session.
import { createCipheriv, createDecipheriv, createHash, createSecretKey, randomBytes } from 'node:crypto';
import { requireFields, validateId } from '../src/domain/validation.mjs';

const lifetime = 30 * 60000;
const nonceBytes = 12;
const tagBytes = 16;

function check(ok) {
  if (!ok) throw new TypeError('Invalid pilot session.');
}

function validSid(sid) {
  return typeof sid === 'string' && sid.length === 43
    && Buffer.from(sid, 'base64url').toString('base64url') === sid;
}

function validate(session) {
  const bound = Object.hasOwn(session, 'membershipVersion');
  requireFields(session, ['token', 'uid', 'tripId', 'expiresAt', ...(bound ? ['membershipVersion'] : [])]);
  const { token, uid, tripId, expiresAt } = session;
  check(typeof token === 'string' && token.trim() && token.length <= 16384);
  check(typeof uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(uid) && !/^__.*__$/.test(uid));
  validateId(tripId);
  check(Number.isSafeInteger(expiresAt));
  if (bound) check(typeof session.membershipVersion === 'string' && /^\d+:\d+$/.test(session.membershipVersion));
  return { token, uid, tripId, expiresAt, ...(bound && { membershipVersion: session.membershipVersion }) };
}

// Bind the ciphertext to its document. Only a cleanup timestamp is public
// to the database, and it must agree with the authenticated expiry.
function seal(key, path, session) {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(path));
  const sealed = Buffer.concat([nonce, cipher.update(JSON.stringify(session)), cipher.final(), cipher.getAuthTag()]);
  return { sealed, purgeAt: new Date(session.expiresAt) };
}

function open(key, path, record) {
  requireFields(record, ['sealed', 'purgeAt']);
  const { sealed, purgeAt } = record;
  check(Buffer.isBuffer(sealed) && sealed.length > nonceBytes + tagBytes);
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, nonceBytes), { authTagLength: tagBytes });
  decipher.setAAD(Buffer.from(path));
  decipher.setAuthTag(sealed.subarray(-tagBytes));
  const plain = Buffer.concat([decipher.update(sealed.subarray(nonceBytes, -tagBytes)), decipher.final()]);
  const session = validate(JSON.parse(plain.toString('utf8')));
  check(purgeAt.toMillis() === session.expiresAt);
  return session;
}

export function createPilotSessions({ db, key, now = Date.now }) {
  check(Buffer.isBuffer(key) && key.length === 32 && typeof now === 'function');
  const secret = createSecretKey(key);
  const records = db.collection('pilotSessions');
  const ref = sid => records.doc(createHash('sha256').update('pilot-session:v1\0').update(sid).digest('hex'));

  async function create(input, previousSid) {
    const session = validate(input);
    const current = now();
    check(Number.isSafeInteger(current) && session.expiresAt > current && session.expiresAt <= current + lifetime);
    check(previousSid == null || validSid(previousSid));
    const sid = randomBytes(32).toString('base64url');
    const next = ref(sid);
    const batch = db.batch();
    batch.create(next, seal(secret, next.path, session));
    const previous = previousSid && ref(previousSid);
    if (previous) batch.delete(previous);
    // Bound cleanup per login without requiring a scheduled job or TTL policy.
    const expired = await records.where('purgeAt', '<=', new Date(current)).limit(16).select().get();
    for (const doc of expired.docs) {
      if (doc.id !== previous?.id) batch.delete(doc.ref);
    }
    await batch.commit();
    return sid;
  }

  function unpack(doc) {
    if (!doc.exists) return null;
    let session;
    try {
      session = open(secret, doc.ref.path, doc.data());
    } catch {
      return null;
    }
    const current = now();
    if (!Number.isSafeInteger(current) || session.expiresAt > current + lifetime) return null;
    return { session, expired: session.expiresAt <= current };
  }

  async function read(sid) {
    if (!validSid(sid)) return null;
    const doc = await ref(sid).get();
    const record = unpack(doc);
    // Keep an authentic record for explicit logout. Login bounds cleanup.
    return record && !record.expired ? record.session : null;
  }

  async function remove(sid, onSignOut) {
    if (!validSid(sid)) return;
    const doc = ref(sid);
    if (!onSignOut) return doc.delete();
    // Explicit logout can revoke drafts after expiry, but cannot revive
    // a session. A missing or unauthentic record never identifies an owner.
    return db.runTransaction(async tx => {
      const row = await tx.get(doc);
      if (!row.exists) return;
      const record = unpack(row);
      if (record) {
        const { uid, membershipVersion } = record.session;
        await onSignOut(tx, uid, membershipVersion);
      }
      tx.delete(doc);
      return Boolean(record);
    });
  }

  return Object.freeze({ create, read, remove });
}
