import assert from "node:assert/strict";
import test from "node:test";
import {isConnectionError} from './access.mjs';

test('access denial is never classified as a retryable network failure', () => {
  assert.ok(isConnectionError({code:'firestore/unavailable'}));
  assert.ok(isConnectionError({code:'auth/network-request-failed'}));
  assert.equal(isConnectionError({code:'firestore/permission-denied'}),false);
});
