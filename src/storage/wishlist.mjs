import { validateWishlist } from '../domain/wishlist.mjs';

export function createWishlistStorage(store, scope = location.protocol === 'file:' ? location.pathname : location.origin) {
  const key = 'travel-planner:wishlist:v1:' + scope;
  const local = () => store ?? localStorage;

  function list() {
    try {
      const raw = local().getItem(key);
      return raw === null ? [] : validateWishlist(JSON.parse(raw));
    } catch {
      throw new Error('Could not read your local wishlist. Check browser storage.');
    }
  }

  function clear() {
    local().removeItem(key);
  }

  function replace(previous, next) {
    if (JSON.stringify(previous) !== JSON.stringify(list())) {
      throw new Error('Wishlist changed. Reopen it to review your saved places.');
    }
    validateWishlist(next);
    if (!next.length) return clear();
    local().setItem(key, JSON.stringify(next));
  }

  return { list, replace, clear };
}
