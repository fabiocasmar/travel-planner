// Trusted server only. The caller can select an opaque ID, never an owner,
// storage path, transaction callback, clock or arbitrary recovery snapshot.
import { createHash, randomUUID } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import { fromBackup, toBackup } from '../src/domain/trips.mjs';
import { requireFields, validateId } from '../src/domain/validation.mjs';
import { digest, sharedCopy } from './records.mjs';
import { baseOf, readSharedPlan } from './plans.mjs';

const maxBytes = 256 * 1024;
const maxTtlMs = 30 * 86400000;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const text = data => new TextDecoder('utf-8', { fatal: true }).decode(data);
const types = ['text/plain', 'image/png', 'application/json'];
const privateFiles = trip => trip.collection('privateFiles');

function check(valid) {
  if (!valid) throw new Error('Invalid private file.');
}

async function guarded(work) {
  try {
    return await work();
  } catch {
    // Collapse parser, authentication, existence and SDK errors. None of the
    // original inputs, tokens, filenames or exception strings cross this edge.
    throw new Error('Private file operation unavailable.');
  }
}

// Restricted PNG profile for screenshots. Reject metadata, trailing data,
// alternate color encodings, broken checksums and oversized decompression.
function validatePng(data) {
  check(data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  const blocks = [];
  let offset = 8;
  let stride;
  let height;
  while (offset < data.length) {
    const size = data.readUInt32BE(offset);
    const end = offset + 12 + size;
    check(end <= data.length);
    const type = data.toString('latin1', offset + 4, offset + 8);
    const bytes = data.subarray(offset + 8, end - 4);
    check(crc32(data.subarray(offset + 4, end - 4)) === data.readUInt32BE(end - 4));
    if (offset === 8) {
      check(type === 'IHDR' && size === 13 && bytes[8] === 8 && [2, 6].includes(bytes[9])
        && bytes[10] === 0 && bytes[11] === 0 && bytes[12] === 0);
      const width = bytes.readUInt32BE(0);
      height = bytes.readUInt32BE(4);
      check(width > 0 && height > 0 && width <= 2048 && height <= 2048 && width * height <= 1048576);
      stride = 1 + width * (bytes[9] === 6 ? 4 : 3);
    } else if (type === 'IDAT') {
      blocks.push(bytes);
    } else {
      check(type === 'IEND' && size === 0 && end === data.length && blocks.length);
      const compressed = Buffer.concat(blocks);
      const { buffer, engine } = inflateSync(compressed, { maxOutputLength: stride * height, info: true });
      check(buffer.length === stride * height && engine.bytesWritten === compressed.length);
      for (let i = 0; i < height; i++) check(buffer[i * stride] <= 4);
      return;
    }
    offset = end;
  }
  check(false);
}

function validateData(data, mediaType, tripId) {
  check(Buffer.isBuffer(data) && data.length > 0 && data.length <= maxBytes);
  if (mediaType === 'image/png') return validatePng(data);
  if (mediaType === 'application/json') {
    const recovered = fromBackup(JSON.parse(text(data)));
    check(recovered.tripId === tripId);
    return;
  }
  const value = text(data);
  check(mediaType === 'text/plain' && value.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value));
}

function parseUpload(input) {
  requireFields(input, ['mediaType', 'base64', 'sha256', 'ttlMs']);
  check(['text/plain', 'image/png'].includes(input.mediaType));
  check(typeof input.base64 === 'string' && input.base64.length <= 4 * Math.ceil(maxBytes / 3));
  const bytes = Buffer.from(input.base64, 'base64');
  check(bytes.toString('base64') === input.base64 && sha256(bytes) === input.sha256);
  return bytes;
}

function metadata(scope, doc) {
  const row = doc.data();
  check(row?.ownerUid === scope.uid);
  const info = row.info;
  requireFields(info, ['fileId', 'mediaType', 'sha256', 'size', 'createdAt', 'expiresAt']);
  check(doc.id === validateId(info.fileId) && row.binding === digest([scope.trip.id, scope.uid, info]));
  check(types.includes(info.mediaType) && (info.mediaType !== 'application/json' || scope.role === 'owner'));
  check(Number.isSafeInteger(info.size) && info.size > 0 && info.size <= maxBytes
    && typeof info.sha256 === 'string' && /^[0-9a-f]{64}$/.test(info.sha256));
  check(Number.isSafeInteger(info.createdAt) && Number.isSafeInteger(info.expiresAt)
    && info.expiresAt > info.createdAt && info.expiresAt - info.createdAt <= maxTtlMs);
  return info;
}

async function sweep({ tx, trip, now }) {
  const rows = await tx.get(privateFiles(trip).select('info.expiresAt'));
  const current = now();
  let live = 0;
  for (const row of rows.docs) {
    if (row.get('info.expiresAt') <= current) tx.delete(row.ref);
    else live++;
  }
  return live;
}

async function insert(scope, mediaType, data, ttlMs) {
  check(Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= maxTtlMs);
  validateData(data, mediaType, scope.trip.id);
  // Bound the total amount of private data an ACL change must remove at once.
  check(await sweep(scope) < 16);
  const fileId = randomUUID();
  const createdAt = scope.now();
  const info = { fileId, mediaType, sha256: sha256(data), size: data.length, createdAt, expiresAt: createdAt + ttlMs };
  scope.tx.create(privateFiles(scope.trip).doc(fileId), {
    ownerUid: scope.uid, info, data, binding: digest([scope.trip.id, scope.uid, info]),
  });
  return info;
}

export function createPrivateFiles({ enabled = false, access } = {}) {
  if (enabled !== true || !access) return null;
  const run = (token, tripId, permission, work) => guarded(() => access.withTrip(token, tripId, permission, work));
  return Object.freeze({
    upload: (token, tripId, input) => run(token, tripId, 'edit', scope => {
      const data = parseUpload(input);
      return insert(scope, input.mediaType, data, input.ttlMs);
    }),
    saveRecovery: (token, tripId, ttlMs) => run(token, tripId, 'owner', async scope => {
      const { value } = await readSharedPlan(scope);
      const data = Buffer.from(JSON.stringify(toBackup(sharedCopy(value))));
      return insert(scope, 'application/json', data, ttlMs);
    }),
    list: (token, tripId) => run(token, tripId, 'read', async scope => {
      const rows = await scope.tx.get(privateFiles(scope.trip).where('ownerUid', '==', scope.uid)
        .select('ownerUid', 'info', 'binding'));
      return rows.docs.map(doc => metadata(scope, doc)).filter(info => info.expiresAt > scope.now());
    }),
    download: (token, tripId, fileId) => run(token, tripId, 'read', async scope => {
      const doc = await scope.tx.get(privateFiles(scope.trip).doc(validateId(fileId)));
      const info = metadata(scope, doc);
      check(info.expiresAt > scope.now());
      const data = doc.get('data');
      validateData(data, info.mediaType, tripId);
      check(data.length === info.size && sha256(data) === info.sha256);
      return { ...info, base64: data.toString('base64') };
    }),
    remove: (token, tripId, fileId) => run(token, tripId, 'edit', async scope => {
      const doc = await scope.tx.get(privateFiles(scope.trip).doc(validateId(fileId)));
      metadata(scope, doc);
      scope.tx.delete(doc.ref);
      return { removed: true };
    }),
    purgeExpired: (token, tripId) => run(token, tripId, 'owner', async scope => {
      await sweep(scope);
      return { swept: true };
    }),
    // Trusted administrative command only. The file controller has no endpoint
    // for deleting a whole trip. A stale revision or failed write rolls back all.
    deleteTrip: (token, tripId, input) => run(token, tripId, 'owner', async ({ tx, trip, db }) => {
      requireFields(input, ['base', 'confirmed']);
      requireFields(input.base, ['revision', 'currentVersionId', 'routeRevision', 'factsRevision']);
      validateId(input.base.currentVersionId);
      const marker = await tx.get(trip);
      check(input.confirmed === true && digest(input.base) === digest(baseOf(marker.data())));
      const registry = db.collection('tripAccess').doc(tripId);
      const remove = [trip, registry];
      for (const [parent, collections] of [
        [trip, ['parts', 'versions', 'requests', 'privateFiles', 'assistantGrants']], [registry, ['members', 'invitations']],
      ]) {
        for (const name of collections) {
          const snapshot = await tx.get(parent.collection(name).select());
          for (const doc of snapshot.docs) remove.push(doc.ref);
        }
      }
      for (const ref of remove) tx.delete(ref);
      return { removed: true };
    }),
  });
}

// The hosting session supplies identity and the trip. The request body chooses
// only one of these operations and cannot inject a different session scope.
export function createPrivateFileHandler(options) {
  const files = createPrivateFiles(options);
  if (!files) return null;
  return ({ token, tripId, input }) => guarded(() => {
    switch (input?.op) {
      case 'list':
      case 'purgeExpired':
        requireFields(input, ['op']);
        return files[input.op](token, tripId);
      case 'upload':
        requireFields(input, ['op', 'file']);
        return files.upload(token, tripId, input.file);
      case 'saveRecovery':
        requireFields(input, ['op', 'ttlMs']);
        return files.saveRecovery(token, tripId, input.ttlMs);
      case 'remove':
      case 'download':
        requireFields(input, ['op', 'fileId']);
        return files[input.op](token, tripId, input.fileId);
      default:
        check(false);
    }
  });
}
