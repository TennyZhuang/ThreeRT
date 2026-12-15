import assert from "node:assert/strict";
import test from "node:test";
import {BufferAttribute,BufferGeometry,InterleavedBuffer,InterleavedBufferAttribute,DynamicDrawUsage} from "three/webgpu";
import {policy} from "./tuning.ts";
import {decodeAttributes} from "../tuning/anatomy/anatomy.ts";
import {geometryRevision} from '../tuning/anatomy/revision.ts';

function fixture(floatAngle:boolean) {
  const geometry=new BufferGeometry();
  const triples=()=>new BufferAttribute(new Float32Array(9),3);
  const packed=(values:Int16Array|Uint16Array,size:number)=>{
    const buffer=new InterleavedBuffer(values,size+1);
    return new InterleavedBufferAttribute(buffer,size,0,true);
  };
  geometry.setAttribute("position",triples());
  geometry.setAttribute("_hinge",triples());
  const normal=packed(new Int16Array([32767,0,0,32456, 0,-32768,0,12345, 0,0,-32767,1024]),3);
  normal.name="surfaceNormal";
  normal.data.setUsage(DynamicDrawUsage);
  geometry.setAttribute("normal",normal);
  geometry.setAttribute("_axis",packed(new Int16Array([23170,23170,0,1024, 0,0,-32767,15, 32767,0,0,-1243]),3));
  geometry.setAttribute("_theta",floatAngle?new BufferAttribute(new Float32Array([0,.24,2.42]),1):
    packed(new Uint16Array([0,6000, 32767,4400, 65535,128]),1));
  return geometry;
}

test("animation inputs are dense Float32 views of the glTF accessors, excluding padding",()=>{
  for(const floatAngle of [true,false]) {
    const g=fixture(floatAngle);
    const attrs=g.attributes;
    const {position,normal,_axis:axis,_hinge:hinge,_theta:theta}=attrs;
    const original=normal.array.slice();
    assert.equal(decodeAttributes(g),true);
    assert.equal(g.attributes,attrs);
    assert.equal(attrs.position,position);
    assert.equal(attrs._hinge,hinge);
    assert.equal(attrs.normal.name,"surfaceNormal");
    assert.equal((attrs.normal as BufferAttribute).usage,DynamicDrawUsage);
    if(floatAngle)assert.equal(attrs._theta,theta);
    for(const [key,source] of [["normal",normal],["_axis",axis],["_theta",theta]] as const) {
      const a=attrs[key];
      assert.ok(a.array instanceof Float32Array);
      assert.equal(a.normalized,false);
      assert.equal(a.itemSize,source.itemSize);
      assert.equal(a.array.length,source.count*source.itemSize);
      for(let i=0,k=0;i<source.count;i++)for(let j=0;j<source.itemSize;j++){
        assert.equal(a.array[k++],Math.fround(source.getComponent(i,j)));
      }
    }
    assert.equal(decodeAttributes(g),false);
    attrs.normal.setXYZ(0,0,1,0);
    assert.deepEqual(normal.array,original);
  }
});

test("unknown or incomplete attribute layouts are left intact",()=>{
  for(const change of [
    (g:BufferGeometry)=>g.deleteAttribute("_hinge"),
    (g:BufferGeometry)=>g.attributes._axis.normalized=false,
    (g:BufferGeometry)=>g.attributes._theta.normalized=false,
    (g:BufferGeometry)=>(g.attributes.normal as InterleavedBufferAttribute).offset=1,
    (g:BufferGeometry)=>g.setAttribute("position",new BufferAttribute(new Float32Array(12),3)),
  ]){
    const g=fixture(false);
    change(g);
    const before={...g.attributes};
    assert.equal(decodeAttributes(g),false);
    for(const [key,attr] of Object.entries(before))assert.equal(g.attributes[key],attr);
  }
});

test("decoder registration is restricted to the audited anatomy revision",()=>{
  const game={trial:"anatomy",entry:"main.js",revision:{modules:{"main.js":{sha256:geometryRevision}}}};
  const host=globalThis as any;
  const previous=host.__threeRTDecode;
  const installAnatomy=(boot:any)=>policy(boot).initialize?.(boot,()=>{});
  try {
    delete host.__threeRTDecode;
    for (const boot of [{},{game,tune:"stock"},{game:{...game,revision:undefined}},
      {game:{...game,entry:"next.js"}},{game:{...game,revision:{modules:{"main.js":{sha256:"other"}}}}}]){
      installAnatomy(boot);
      assert.equal(host.__threeRTDecode,undefined);
    }
    installAnatomy({game});
    assert.equal(host.__threeRTDecode,decodeAttributes);
    installAnatomy({game,tune:"stock"});
    assert.equal(host.__threeRTDecode,undefined);
  } finally {
    if (previous)host.__threeRTDecode=previous;
    else delete host.__threeRTDecode;
  }
});
