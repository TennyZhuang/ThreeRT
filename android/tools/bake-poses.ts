// Optional Mac build-time calibration. This operates only inside the ignored
// Metal/JSC test, on a temporary copy of our own host assets. The guest is
// loaded from its publisher with digest verification. Save no faces, meshes,
// vertices, poses, transforms, source or snapshots of the publisher module.
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {geometryRevision} from '../runtime/geometry.ts';
import type {Modules, Edit} from '../runtime/modules.ts';

function sweep(apply:(s:any,t:any)=>void,state:any,options:any,steps:number) {
  const g=globalThis as any;
  if (g.__baked || !state.inst?.ret3 || !(state.scm>0))return;
  g.__baked=true;
  const save=g.__threeRTVisualPose;
  g.__threeRTVisualPose=undefined;
  let solves=0;
  const sample=(x:number)=>{
    g.__candidate=[[],[]];
    apply({...state,scm:x},options);
    ++solves;
    return g.__candidate.map((costs:number[])=>{
      if(!costs.length)throw Error('No reference candidates at '+x);
      return costs.indexOf(Math.min(...costs));
    }).join(',');
  };
  // Scan for changes of the optimal discrete pose. Refine each jump using
  // the unrounded movement parameter, retaining the first winner on ties.
  const groups=[];
  let previous=sample(0);
  for(let i=1;i<=steps;i++){
    const next=sample(i/steps);
    if(next===previous)continue;
    let lo=(i-1)/steps,hi=i/steps;
    for(let b=0;b<17;b++){
      const mid=(lo+hi)/2;
      const key=sample(mid);
      if(key===previous)lo=mid;
      else if(key===next)hi=mid;
      else throw Error('Multiple transitions in one interval. Increase precision.');
    }
    groups.push([+(0.5*(lo+hi)).toFixed(9),...previous.split(',').map(Number)]);
    previous=next;
  }
  groups.push([1,...previous.split(',').map(Number)]);
  g.__candidate=null;
  g.__threeRTVisualPose=save;
  console.log('ThreeRT calibration',solves,JSON.stringify(groups));
}

const cwd=fileURLToPath(new URL('../../',import.meta.url));
const path=mkdtempSync(join(tmpdir(),'threert-poses-'));
try {
  cpSync(join(cwd,'out/android/assets'),path,{recursive:true});
  const file=join(path,'modules.json');
  const catalog:Record<string,{modules:Modules}>=JSON.parse(readFileSync(file,'utf-8'));
  const plan=Object.values(catalog).flatMap(r=>Object.values(r.modules)).find(p=>p.sha256===geometryRevision);
  if(!plan)throw Error('Unsupported module digest');
  const steps=process.argv.includes('--full')?1000:50;
  const probe:Edit[]=[
    // Seek after the ordinary timeline has started. The production input
    // gestures, cache precision and simulation clock are untouched.
    [1324351,1324351,'r>1.9&&r<48&&(r=48),'],
    [1302308,1302309,'12'],
    [1297537,1297537,'||globalThis.__candidate&&t.startsWith("scm")'],
    [1305920,1305920,'('+sweep.toString()+')(At,e,t,'+steps+');'],
    [1298242,1298242,'globalThis.__candidate?.[0].push(m),'],
    [1298533,1298533,'globalThis.__candidate?.[1].push(r),'],
  ];
  plan.edits.push(...probe);
  plan.edits.sort(([i,a],[j,b])=>i-j||b-a);
  writeFileSync(file,JSON.stringify(catalog));
  const run=spawnSync('cargo',['test','--offline','--locked','--profile','device','--manifest-path',
    'android/native/Cargo.toml','native_catalog_trial','--','--ignored','--nocapture'],{
    cwd,encoding:'utf8',maxBuffer:8<<20,env:{...process.env,THREERT_TRIAL_ASSETS:path,
      THREERT_TRIAL:'anatomy',THREERT_TRIAL_FIXED:'1',THREERT_TRIAL_PRESET:'rapid',
      THREERT_TRIAL_FRAMES:'350',THREERT_TRIAL_TIMEOUT:'1800'}
  });
  const result=run.stderr?.split('\n').find(s=>s.includes('ThreeRT calibration'));
  if(run.status!==0||!result)throw run.error??Error(run.stderr?.slice(-1200)||'Calibration failed');
  console.log(result);
} finally {
  rmSync(path,{recursive:true,force:true});
}
