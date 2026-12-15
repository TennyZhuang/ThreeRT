// Build-time catalog extensions. These imports never enter the APK.
import type {ExtendPlan} from '../../tools/plan.ts';
import {profileFor, type Adapter} from './profiles.ts';
import {extendAnatomy} from './anatomy/plan.ts';

const extensions: Partial<Record<Adapter, {metadata?:string[]; extend?:ExtendPlan}>> = {
  anatomy: {metadata:['things.json','assets.json'], extend:extendAnatomy},
  coast: {metadata:['assets.json']},
  arena: {metadata:['things.json','assets.json',...[1,2,3].map(i=>'models/arena/tree-'+i+'-clumps.json')]},
};

export function preparation(digest:string) {
  const p = profileFor(digest);
  if (p) return extensions[p.adapter];
}
