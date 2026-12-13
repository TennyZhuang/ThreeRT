import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {parse} from 'acorn';
import {geometryRevision,geometryKernels} from '../runtime/geometry.ts';
import {planGeometry} from '../tools/geometry-plan.ts';
import {applyPlan,type Edit,type ModulePlan} from '../runtime/modules.ts';

// These deliberately do no geometry math. Exercise the structural hooks
// without downloading a title or carrying any publisher code or art.
const fixture=`
class DemoMesh {}
function cast() {}
DemoMesh.prototype.raycast=cast;
const attributes=sample.geometry.attributes;
(sample.userData.frame={
  points:attributes.position.array.slice(), axes:attributes.normal.array.slice(),
  fixed:attrs.pivot.array, vectors:attrs.axes.array, weights:attrs.angles.array, time:0
},trace('captured'));
{
  const p=attributes.position,n=attributes.normal,op=p.array,on=n.array,
    {start,vector,center,axis,weight}=fixture;
  for (let slot=0,len=weight.length;slot<len;slot++){
    const base=slot*3, angle=weight[slot]*scale;
    trace('sample'+base);
  }
  p.needsUpdate=true,n.needsUpdate=true,sample.geometry.computeBoundingSphere();
}
for (const batch of [sample]) batch.geometry.computeBoundingSphere();
for (const second of [sample]) trace('recompute'),second.geometry.computeBoundingSphere();
let hits=0;
const corner={fromArray(){return this;},applyMatrix4(){}};
const field='segments';
for(const [start,end] of fixture[field]) {
  corner.fromArray(start).applyMatrix4(sample.matrixWorld);
  corner.fromArray(end).applyMatrix4(sample.matrixWorld);
  hits+=segment.intersectObjects(targets,false).length;
}
trace('hits'+hits);
{
  const pairs=fixture.segments;
  const xyz=sample.geometry.attributes.position;
  for(const [start,end] of pairs) {
    segment.intersectObjects(targets,false).length&&trace('probe'+start);
  }
}
{
  const point=attributes.position,indices=surface.index,transform=sample.matrixWorld;
  for(let offset=0;offset<indices.count;offset+=3)
    for(let side=0;side<2;side++){
      limit.containsPoint(offset);limit.containsPoint(side);
      segment.intersectObjects(targets,false);
      trace('edge'+(offset+side));
    }
}`;

const edits:Edit[]=[];
const ast=parse(fixture,{ecmaVersion:'latest',sourceType:'module'});
planGeometry(ast,geometryRevision,edits);
edits.sort((a,b)=>a[0]-b[0]);
const generated=applyPlan(fixture,{length:fixture.length,sha256:geometryRevision,edits});

function run(body:string,handler?:'decline'|'accept'|'mixed') {
  const trace:string[]=[];
  const append=(s:string)=>{trace.push(s);};
  const attribute=()=>({array:[0,1,2],needsUpdate:false});
  const attributes={position:attribute(),normal:attribute()};
  const geometry={attributes,computeBoundingSphere(){append('bound');}};
  const sample={geometry,userData:{}};
  const fast=handler==='accept';
  const context:any={
    sample,trace:append,scale:1,attrs:{pivot:attribute(),axes:attribute(),angles:attribute()},
    fixture:{start:[],vector:[],center:[],axis:[],weight:[0,1],segments:[[0,1],[1,2]]},
    surface:{index:{count:9}},limit:{containsPoint(){}},segment:{intersectObjects(){return [0];}},targets:[]
  };
  if(handler) {
    context.__threeRTDecode=(g:unknown)=>{assert.equal(g,geometry); if (fast) append('decode');};
    context.__threeRTCount=()=>fast?()=>{append('finish');return 3;}:null;
    context.__threeRTGeometry={
      rotate(){if (fast) append('rotate');return fast;},
      bounds(g:unknown){assert.equal(g,geometry);if (fast) append('native');return fast;},
      segments(pairs:unknown[],src:unknown,targets:unknown,caster:unknown,method:unknown,direct?:boolean) {
        assert.equal(src,sample);
        assert.equal(targets,context.targets);
        assert.equal(caster,context.segment);
        assert.equal(typeof method,'function');
        if (direct) {
          assert.ok(!fast,'count and filtering cannot both run');
          if (handler==='mixed') return [pairs[0]];
        }
        return fast?[pairs[0]]:pairs;
      },
      endpoints(){return fast?new Uint32Array([0,6]):null;}
    };
  }
  runInNewContext(body,context);
  assert.equal(attributes.position.needsUpdate,true);
  assert.equal(attributes.normal.needsUpdate,true);
  return trace;
}

test('missing and declining geometry helpers preserve loop execution',()=>{
  assert.deepEqual(run(generated),run(fixture));
  assert.deepEqual(run(generated,'decline'),run(fixture));
  assert.deepEqual(run(generated,'mixed'),run(fixture).map(x=>x==='hits2'?'hits1':x));
});

test('decode precedes snapshots, dirty marks survive and inner edge order is stable',()=>{
  assert.equal(edits.length,11);
  assert.deepEqual(run(generated,'accept'),[
    'decode','captured','rotate','native','native','recompute','native','finish','hits5','probe0','edge0','edge1','edge6','edge7'
  ]);
});

test('only a reviewed module plan carries these optional geometry edits',()=>{
  const plans:Record<string,{modules:Record<string,ModulePlan>}>=JSON.parse(
    readFileSync(new URL('../catalog/modules.json',import.meta.url),'utf8'));
  let count=0;
  for(const revision of Object.values(plans))for(const plan of Object.values(revision.modules)){
    const hooks=plan.edits.filter(([, ,code])=>/(?:__threeRT(?:Geometry|Decode|Count)|__trtEnd)/.test(code));
    if (!hooks.length)continue;
    assert.equal(plan.sha256,geometryRevision);
    assert.equal(hooks.length,10);
    count++;
  }
  assert.equal(count,1);
  const unknown:Edit[]=[];
  planGeometry(ast,'unreviewed',unknown);
  assert.deepEqual(unknown,[]);
  const game={trial:'anatomy',entry:'fixture',revision:{modules:{fixture:{sha256:geometryRevision}}}};
  const native={sphere(){},endpointFaces(){}};
  assert.equal(geometryKernels(native,{game,tune:'stock'}),undefined);
  assert.equal(geometryKernels(native,{game:{...game,entry:'new'}}),undefined);
});
