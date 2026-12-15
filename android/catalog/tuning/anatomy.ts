import type {Factory} from './bind.ts';
import { installBatches } from './anatomy/batches.ts';
import { installAnatomy, anatomyBudget } from './anatomy/anatomy.ts';
import { installQueries } from './anatomy/geometry.ts';
import { installGrain } from './anatomy/grain.ts';
import { installVisualLod } from './anatomy/pose.ts';
import { installUnshadowedKeys } from './anatomy/shadow-keys.ts';
import { simplifySurface } from './anatomy/surface.ts';

const create: Factory = (boot,_choice,hostServices) => ({
  directColor: true,
  raycast: boot.tune !== 'stock' ? installQueries : undefined,
  geometry: {
    exclude: g => !!g.__threeRTBatch,
    budget: boot.preset === 'rapid' && boot.tune !== 'stock' ? anatomyBudget : undefined,
  },
  initialize(settings,report) {
    const host = globalThis as any;
    host.__threeRTPrewarm = (work:()=>void,delay:number) => {
      if (settings.tune === 'stock') return setTimeout(work,delay);
      if (settings.diagnostic) report({type:'diagnostic',speculativePrewarm:'on demand'});
    };
    installAnatomy(settings);
    installVisualLod(settings);
  },
  beforeDisplay(renderer,settings) {
    installBatches(renderer,settings);
    installGrain(renderer,settings);
    simplifySurface(renderer,settings);
    installUnshadowedKeys(renderer,settings,hostServices.guardShadowToggle);
  },
});
export default create;
