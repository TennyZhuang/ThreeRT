import type {Factory} from './bind.ts';
import { installDerby } from './derby/derby.ts';

const create: Factory = (_boot,_choice,services) => ({
  glossy: true,
  geometry: {indexedAttributes:['dmg'], stableTopology:g => !!g.attributes.dmg},
  afterDisplay: (renderer,settings) => installDerby(renderer,settings,services.planarRoughness),
});
export default create;
