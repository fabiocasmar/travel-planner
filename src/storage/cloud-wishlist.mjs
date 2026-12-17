import { validateWishlist } from '../domain/wishlist.mjs';
import { readPrivate, savePrivate } from './cloud-private.mjs';

export function createWishlistStorage() {
  const list = () => readPrivate('wishlist', []);
  function replace(previous, next) {
    if (JSON.stringify(previous) !== JSON.stringify(list())) throw new Error('Wishlist changed. Reopen it to continue.');
    return savePrivate('wishlist', validateWishlist(next));
  }
  return { hosted: true, list, replace, clear: () => savePrivate('wishlist', []) };
}
