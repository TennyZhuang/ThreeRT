import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BufferGeometry,InterleavedBuffer,InterleavedBufferAttribute} from 'three';
import {cachedBounds} from '../runtime/bounds.ts';

function fixture(){
  const g=new BufferGeometry();
  const make=(offset:number)=>new InterleavedBufferAttribute(
    new InterleavedBuffer(new Int16Array([offset,0,1,10,300,-1,0,90]),4),3,0,true);
  g.setAttribute('position',make(130));
  g.morphAttributes.position=[make(310)];
  g.computeBoundingSphere();
  let misses=0;
  // The Rust snapshot binding has separate subarray + alias tests.
  const bounds=cachedBounds(()=>{misses++;return false;},view=>{
    const data=(v:ArrayBufferView)=>Buffer.from(v.buffer,v.byteOffset,v.byteLength);
    const copy=Buffer.from(data(view));
    return candidate=>data(candidate).equals(copy);
  });
  return {g,bounds,misses:()=>misses};
}

test('interleaved sphere cache is sensitive to aliases, strides, methods and morphs',()=>{
  const mutations:Array<(g:any)=>void>=[
    g=>g.attributes.position.array[0]++,
    g=>new Uint8Array(g.morphAttributes.position[0].array.buffer)[1]++,
    g=>g.attributes.position.offset++,
    g=>g.attributes.position.data.stride++,
    g=>g.attributes.position.normalized=false,
    g=>g.attributes.position.getX=()=>0,
    g=>g.morphTargetsRelative=true,
    g=>g.morphAttributes.position.length=0,
    g=>g.boundingSphere.radius++,
    g=>g.boundingSphere.center.x=0,
    g=>g.computeBoundingSphere=()=>{}
  ];
  for(const change of mutations){
    const {g,bounds,misses}=fixture();
    const original=g.boundingSphere!.clone();
    assert.equal(bounds(g),true);
    assert.equal(bounds(g),true);
    assert.ok(original.equals(g.boundingSphere!));
    assert.equal(misses(),0);
    change(g);
    assert.equal(bounds(g),false);
    assert.equal(misses(),1);
  }
});

test('missing native snapshot and custom geometry preserve original call ownership',()=>{
  const {g,bounds,misses}=fixture();
  const plain=()=>false;
  assert.equal(cachedBounds(plain),plain);
  let ran=false;
  g.computeBoundingSphere=()=>{ran=true;};
  assert.equal(bounds(g),false);
  assert.equal(ran,false);
  assert.equal(misses(),1);
});
