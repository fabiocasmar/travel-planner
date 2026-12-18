// One encrypted form per verified owner in this tab. No user identifiers,
// key material or form values in the storage key, URLs or error messages.
const lifetime = 30 * 60000;
const limit = 32 * 1024;
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const encode = bytes => btoa(String.fromCharCode(...bytes));

export async function openDrafts(encodedKey, storage = sessionStorage, now = Date.now, scope) {
  const raw = decode(encodedKey);
  if (raw.length !== 32) throw new TypeError('Invalid draft key.');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const id = scope ? decode(scope) : new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  if (id.length !== 32) throw new TypeError('Invalid draft scope.');
  const slot = 'planner-draft:v1:' + encode(id);
  const additionalData = new TextEncoder().encode(slot);
  let version = 0, expires = 0;

  function clear() {
    version++;
    expires = 0;
    storage.removeItem(slot);
  }

  async function put(draft) {
    // Completion order is independent of typing order and dialog lifetime.
    const current = ++version;
    try {
      const deadline = now() + lifetime;
      const plain = new TextEncoder().encode(JSON.stringify({ deadline, draft }));
      if (plain.length > limit) throw new RangeError('Draft too large.');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain);
      if (version !== current) return false;
      storage.setItem(slot, encode(iv) + encode(new Uint8Array(encrypted)));
      expires = deadline;
      return true;
    } catch (error) {
      // An earlier snapshot must never stand in for the rejected edit.
      // A late error from a superseded write cannot erase a newer draft.
      if (version !== current) return false;
      clear();
      throw error;
    }
  }

  async function read() {
    const value = storage.getItem(slot);
    if (value == null) return null;
    const current = version;
    try {
      if (value.length > 16 + Math.ceil((limit + 16) / 3) * 4) throw new RangeError();
      const iv = decode(value.slice(0, 16));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, decode(value.slice(16)));
      const { deadline, draft } = JSON.parse(new TextDecoder().decode(plain));
      const remaining = deadline - now();
      if (!Number.isSafeInteger(deadline) || remaining <= 0 || remaining > lifetime) throw new RangeError();
      if (version !== current) return null;
      expires = deadline;
      return draft;
    } catch {
      if (version === current) clear();
      return null;
    }
  }

  return { read, put, clear, slot, get expires() { return expires; } };
}
