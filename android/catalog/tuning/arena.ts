import type {Factory} from './bind.ts';
import { installRideGeometry, rideBudget } from './arena/ride-geometry.ts';
import { ridingDetail, reduceFur } from './arena/riding.ts';

const create: Factory = boot => ({
  directColor: true,
  stableShadows: boot.preset === 'rapid',
  geometry: {
    indexedAttributes: ['coatColour','coatLength'],
    budget: boot.preset === 'rapid' && boot.tune !== 'stock' ? rideBudget : undefined,
  },
  beforeDisplay(renderer,settings) {
    installRideGeometry(renderer,settings);
    ridingDetail(renderer,settings);
    reduceFur(renderer,settings);
  },
});
export default create;
