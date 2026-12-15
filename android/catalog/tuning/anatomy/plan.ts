import {ancestor, simple} from 'acorn-walk';
import type {Edit} from '../../../runtime/modules.ts';
import {planGeometry} from './geometry-plan.ts';
import {planPose} from './pose-plan.ts';
import {geometryRevision} from './revision.ts';

const key = (n:any) => n?.computed ? n.property?.value : n?.property?.name;

// These optional accelerators are valid for one immutable module only.
export function extendAnatomy(ast:any,digest:string,edits:Edit[]) {
  if (digest !== geometryRevision) return;
  let speculativeJobs=0;
  ancestor(ast,{
    CallExpression(n:any,path:any[]){
      // One catalog revision warms a matrix of future time/variant pairs.
      // It evaluates and applies a speculative state, then immediately
      // re-applies the real state, all on the render thread. Defer the work
      // to the ordinary on-demand path. Never change real timeline updates.
      if(n.callee.name==='setTimeout'&&n.arguments[1]?.value===1500){
        const timer=n.arguments[0];
        const block=path.findLast(m=>m.type==='BlockStatement');
        const fn=block?.body.flatMap((x:any)=>x.declarations??[]).find((x:any)=>x.id.name===timer.name)?.init;
        if(fn?.type==='ArrowFunctionExpression'){
          let pairs=0,shift=false,again=false;
          simple(fn.body,{CallExpression(m:any){
            if(key(m.callee)==='apply'&&key(m.arguments[0]?.callee)==='evaluate'&&
              m.callee.object.name===m.arguments[0].callee.object.name)pairs++;
            if(key(m.callee)==='shift')shift=true;
            if(m.callee.name==='setTimeout'&&m.arguments[0].name===timer.name&&m.arguments[1]?.value===40)again=true;
          }});
          if(pairs===2&&shift&&again){
            speculativeJobs++;
            edits.push([n.callee.start,n.callee.end,'(globalThis.__threeRTPrewarm??globalThis.setTimeout)']);
          }
        }
      }
    },
  } as any);
  if (speculativeJobs!==1) throw Error('Unrecognized speculative setup. Inspect the title revision.');
  planGeometry(ast,digest,edits);
  planPose(ast,digest,edits);
}
