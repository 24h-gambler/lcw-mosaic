export { itemFor, picturesFor } from '../dialog/hints.js';
import { shopSayOffers } from '../frame/shop-say.js';

/** The axe's own order lines exist at L2 (the same lines the ask-in-English shop window uses). */
export function shopSayOffersForTest(): number {
  return shopSayOffers('axe', 'L2').length;
}
