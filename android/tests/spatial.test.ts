import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {transformSync} from 'esbuild';
import {planModule} from '../tools/plan.ts';
import {applyPlan} from '../runtime/modules.ts';

function transform(code:string,versionedQueries=true) {
  const {plan}=planModule(new TextEncoder().encode(code),undefined,{versionedQueries});
  return applyPlan(code,plan);
}

const segment=`
  const len = end.distanceTo(start);
  if(len < 0.001) continue;
  ray.set(start,end.sub(start).divideScalar(len));
  ray.far=len;
  if (ray.intersectObjects(targets,false).length) hits++;`;

function edges(a:string,b:string,inner=true){
  return `for(let first=0; first<ix.count; first+=3) {
    ${inner?'for(let edge=0;edge<2;++edge)':''} {
      start.fromBufferAttribute(attr, ix.getX(${a})).applyMatrix4(world);
      end.fromBufferAttribute(attr, ix.getX(${b})).applyMatrix4(world);
      if(!box.containsPoint(start)&&!box.containsPoint(end))continue;
      ${segment}
    }
  }`.replace(/{\s+{/, '{').replace(/}\s+}$/,inner?'} }':'}');
}

test('read-only declarations enable ordered edge probes for distinct index expressions',()=>{
  const original=edges('first + edge','1 + edge + first');
  assert.equal(transform(original,false),original);
  assert.match(transform(original),/segmentFaces.*0\.001,3\)/);
  const renamed=original.replaceAll('edge','side').replaceAll('first','base').replaceAll('len','dist').replaceAll('distgth','length');
  assert.match(transform(renamed),/segmentFaces.*0\.001,3\)/);
  assert.match(transform(edges('first + 2','first',false)),/segmentFaces.*0\.001,4\)/);
  assert.match(transform(edges('first + 1','first + 2',false)),/segmentFaces.*0\.001,2\)/);
  assert.match(transform(edges('first','first + 1',false)),/segmentFaces.*0\.001,1\)/);
  const counter=`for(let i=0;i<index.count;i+=3){
    v.fromBufferAttribute(position,index.getX(i)).applyMatrix4(m);
    if(!box.containsPoint(v))continue;
    total++;
  }`;
  assert.match(transform(counter),/boxFaces/);
  assert.equal(transform(counter.replace('total++','box.makeEmpty()')),counter.replace('total++','box.makeEmpty()'));
});

test('potential side effects, aliases and unsupported ray semantics keep the JS loop',()=>{
  const original=edges('first+edge','first+edge+1');
  for(const [before,after] of [
    ['first+edge+1','first+edge+edge+1'], ['first+edge','first+first'],
    ['first+=3','first+=4'], ['edge<2','edge<=2'], ['&&','||'],
    ['!box','box'], ['start.from','inspect(); start.from'],
    ['end.from','start.from'], ['hits++','inspect()'], ['false','true'],
    ['ray.set','other.set'], ['ray.far=len','ray.far=len*2'],
    ['targets','world'], ['targets','edge'], ['targets','first'], ['targets','len'],
    ['0.001','unknown()'], ['divideScalar(len)','divideScalar(2)'],
  ]){
    const code=original.replace(before,after);
    assert.notEqual(code,original);
    assert.equal(transform(code),code,before+' to '+after);
  }
});

test('for-of versions neither double-read the iterable nor hoist references on empty input',()=>{
  const code=`for(const [x,y] of load()){
    start.fromArray(x).applyMatrix4(mesh.matrixWorld);
    end.fromArray(y).applyMatrix4(mesh.matrixWorld);
    ${segment}
  }`;
  const patched=transform(code);
  assert.match(patched,/filterSegments/);
  let calls=0;
  new Function('load',patched+' const mesh={}, start={}, end={}, targets=[], ray={};')(()=>{calls++;return [];});
  assert.equal(calls,1);
  const recursive=code.replace('targets,false','targets,true');
  assert.equal(transform(recursive),recursive);
  const custom=code.replace('ray.set','update(); ray.set');
  assert.equal(transform(custom),custom);
});

test('the reference library and its minified build expose the same two optional hooks',()=>{
  for(const [file,marker] of [['MeshBVH.js','triangleBounds'],['build/buildTree.js','centerTree']]){
    const source=readFileSync(new URL('../node_modules/three-mesh-bvh/src/core/'+file,import.meta.url),'utf8');
    for(const input of [source,transformSync(source,{minify:true,format:'esm',target:'es2022'}).code]){
      assert.match(transform(input),new RegExp('Geometry.*'+marker));
      assert.doesNotMatch(transform(input,false),new RegExp('Geometry.*'+marker));
      const unknown=input.replaceAll('primitiveBufferStride','differentStride').replaceAll('raycastObject3D','custom');
      assert.doesNotMatch(transform(unknown),new RegExp('Geometry.*'+marker));
    }
  }
});

test('different BVH ABIs and additional observable work remain in JavaScript',()=>{
  const core=new URL('../node_modules/three-mesh-bvh/src/core/',import.meta.url);
  const tree=readFileSync(new URL('build/buildTree.js',core),'utf8');
  for(const [from,to] of [
    ['nodeCount - nodeIndex','nodeCount'],
    ['nodeCount - nodeIndex','nodeIndex - nodeCount'],
    ['node32 + 6 ] = relativeRightIndex','node32 + 5 ] = relativeRightIndex'],
    ['node16 + 15','node16 + 13'],
    ['const nodeIndex = nodeCount ++','const nodeIndex = ++ nodeCount'],
    ['let nodeCount = 0','observe(); let nodeCount = 0'],
    ['const node32 =','audit( offset ); const node32 ='],
  ]){
    assert.ok(tree.includes(from),from);
    const edited=tree.replace(from,to);
    assert.doesNotMatch(transform(edited),/Geometry.*centerTree/,from);
  }
  const bounds=readFileSync(new URL('MeshBVH.js',core),'utf8');
  for(const injected of ['counter++;','other.changed = true;','watch(targetBuffer);','new Observer();']){
    const edited=bounds.replace('computePrimitiveBounds( offset, count, targetBuffer ) {',m=>m+injected);
    assert.notEqual(edited,bounds);
    assert.doesNotMatch(transform(edited),/Geometry.*triangleBounds/);
  }
});

test('candidate lists keep lexical scope and fall back on unmodified tuples',()=>{
  const source=`for(let[x,y]of edges){
    start.fromArray(x).applyMatrix4(mesh.matrixWorld);
    end.fromArray(y).applyMatrix4(mesh.matrixWorld);
    ${segment}
  }`;
  const patched=transform(source);
  assert.match(patched,/segmentTargets/);
  const run=new Function('globalThis','edges','start','end','mesh','ray','targets',
    'let hits=0;'+patched+';return hits;');
  const vector={fromArray(){return this;},applyMatrix4(){return this;},distanceTo:()=>1,sub(){return this;},divideScalar(){return this;}};
  const edges=Array.from({length:4},()=>[[0,0,0],[1,2,3]]);
  const ray={set(){},intersectObjects:(objects:number[])=>objects},targets=[1];
  const sets=new Map([[edges[1],[]],[edges[3],[]]]);
  const scope={Array,__threeRTGeometry:{filterSegments:()=>edges,segmentTargets:(pair:number[][])=>sets.get(pair)}};
  assert.equal(run({Array},edges,vector,vector,{},ray,targets),4);
  assert.equal(run(scope,edges,vector,vector,{},ray,targets),2);
  const shadow=source.replace('of edges','of x');
  assert.equal(transform(shadow),shadow);
});
