import type {Factory} from './bind.ts';
import { installCandyLighting } from './candy/candy.ts';

const create: Factory = boot => ({
  // This coating loop only selects scalar/vector values.
  compactChoices: (material,fragment) => !!material.isMeshPhysicalMaterial &&
    /\bfor\s*\(/.test(fragment) && /\btexture(?:2D)?\s*\(/.test(fragment),
  stableShadows: ['rapid','mobile'].includes(boot.preset),
  discardSamples: true,
  afterDisplay: installCandyLighting,
});
export default create;
