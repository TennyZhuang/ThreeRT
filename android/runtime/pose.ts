import {supportsAnatomy} from './anatomy.ts';

// A visual LOD for two placement searches in the pinned timeline. The only
// baked data are *indices* into its existing candidate lists. World-space
// positions, directions, visibility, ray distances, morphs, contact and the
// animation curve still come from the current frame. The score is written
// to mesh.userData for diagnostics. No gameplay or UI code reads it.
// See tools/bake-poses.ts. The 1,001-sample scan finds the six ranges.
// Bisection refines the boundaries on the continuous, unrounded parameter.
type Choice = readonly [last:number, angle:number, clearance:number];
const movement: readonly Choice[]=[
  [.075906979,13,19],[.223515453,13,13],[.312073704,4,24],
  [.776047558,2,22],[.956970234,2,21],[1,0,24]
];

function single<T>(rows: T[], index: number) {
  return index>=0 && index<rows.length ? [rows[index]] : rows;
}

function motion(key:string,progress?:number): readonly number[] | undefined {
  if (key==='main') return [9,0];
  if (key==='inf') return [0,11];
  if (typeof progress!=='number'||progress<0||progress>1||
      'scm'+progress.toFixed(3)!==key) return;
  for (const [last,angle,clearance] of movement) {
    if (progress<=last) return [angle,clearance];
  }
}

// A blocked hint falls through to the original scan. An unexpectedly poor
// score does too. When the shortlist is valid we only evaluate its first
// candidate. The exact contact query and both placement transforms are live.
function pair(index:number,maximum:number) {
  let first=false,preferred=false;
  return {
    directions<T>(values:T[],count:number) {
      const row=Math.floor(index/count);
      if (count!==30 || row>=values.length) return values;
      first=true;
      return [values[row],...values];
    },
    points<T>(values:T[]) {
      preferred=first;
      if (!first) return values;
      first=false;
      return single(values,index%values.length);
    },
    get maximum(){return preferred?maximum:0;}
  };
}

export function visualPose(key:string,progress?:number) {
  if (typeof key!=='string') return;
  switch (key) {
    case 'Submandibular_gland_r':return pair(529,1);
    case 'Level_III_lymph_nodes_R_hand':return pair(15,1);
    case 'Level_VA_lymph_nodes_R_hand':return pair(26,0);
  }
  const selection=motion(key,progress);
  if (!selection) return;
  let found=false;
  return {
    angles<T>(values:T[]) {return single(values,selection[0]);},
    clearance<T>(values:T[]) {
      const result=single(values,selection[1]);
      found=result!==values;
      return result;
    },
    // A sole clearance direction cannot lose to another. Its temporary
    // test poses are overwritten by the final continuous transform.
    samples<T>(values:T[]) {return found ? [] : values;}
  };
}

// The original camera checks every visible caption together once per 12
// frames. Spread them across that same period. Only caption opacity is
// sampled. Its position and user input still update on every frame.
export function labelVisibility(){
  let last=-1,slot=0;
  const targets=new WeakMap<object,any>();
  const scratch:any[]=[];
  return {
    due(frame:number) {
      if(frame!==last){last=frame;slot=0;}
      return frame%12===slot++%12;
    },
    blocked(caster:any,objects:any[],owner:object):boolean {
      // Camera coherence: an old blocker is a hint, never an answer. The
      // live filtered list honors removed, hidden and transparent meshes.
      const prior=targets.get(owner);
      scratch.length=0;
      try {
        if(prior && objects.includes(prior) &&
            caster.intersectObject(prior,false,scratch).length)return true;
        const hits=caster.intersectObjects(objects,false,scratch);
        if(hits.length)targets.set(owner,hits[0].object);
        else targets.delete(owner);
        return hits.length!==0;
      } finally {scratch.length=0;}
    }
  };
}

export function installVisualLod(boot:any) {
  const g=globalThis as any;
  if (supportsAnatomy(boot)&&boot.preset==='rapid') {
    g.__threeRTVisualPose=visualPose;
    g.__threeRTLabels??=labelVisibility();
  } else if (g.__threeRTVisualPose===visualPose) {
    delete g.__threeRTVisualPose;
    delete g.__threeRTLabels;
  }
}
