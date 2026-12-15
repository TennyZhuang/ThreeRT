import type {Factory} from './bind.ts';

const create: Factory = boot => ({
  stableShadows: ['rapid','mobile'].includes(boot.preset),
  discardSamples: true,
  rasterQuality: boot.preset === 'rapid' ? 'performance' : 'standard',
  geometry: {budget(object,g) {
    const {position,normal,uv,skinWeight,color} = g.attributes;
    if (boot.preset === 'rapid' && !g.index && !object.isInstancedMesh &&
        !uv && !skinWeight && !color && normal && position?.count >= 22500)
      return {ratio:.11, tolerance:.009};
  }},
});
export default create;
