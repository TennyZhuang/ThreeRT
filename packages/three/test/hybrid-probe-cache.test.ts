import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { MotionRegions, regionCapacity,regionFloats,regionStart } from "../src/hybrid-relight.ts";
import { irradianceWGSL, probeCapacity,probeBytes, type IrradianceProbes } from "../src/hybrid-probe-cache.ts";
import { TemporalFilter } from "../src/hybrid-temporal.ts";
import { rayTracingOptions } from "../src/hybrid-options.ts";

test("probe selection is independent of shadow and specular budgets",()=>{
  for(const on of [true,false]) {
    const opts=rayTracingOptions({quality:"balanced",diffuseBounces:2,irradianceProbes:on});
    assert.equal(opts.irradianceProbes,on);
    assert.ok(opts.diffuseSamples && opts.reflectionSamples);
  }
  assert.throws(()=>rayTracingOptions({irradianceProbes:0 as unknown as boolean}),/boolean/);
  assert.equal(probeCapacity & (probeCapacity-1),0);
  assert.equal(probeBytes,2359296);
  assert.match(irradianceWGSL(),/unused: array<vec4f,34>/);
});

test("world-space probes survive a view change, never a different scene, sky or explicit reset",()=>{
  const temporal=new TemporalFilter(12);
  let cuts=0;
  temporal.probes={invalidate:()=>cuts++} as unknown as IrradianceProbes;
  const data=new Float32Array(regionStart+regionFloats);
  const first=new T.Scene(),second=new T.Scene();
  const camera=new T.PerspectiveCamera();
  const lamp=new T.PointLight(0xffffff,0,6);
  const draw=(s:T.Scene)=>temporal.prepare(data,s,camera,null,[lamp],[lamp]);
  assert.equal(draw(first),1);
  assert.equal(draw(first),2);
  const initial=cuts;
  camera.rotation.y=Math.PI;
  assert.equal(draw(first),1);
  assert.equal(cuts,initial);
  lamp.intensity=3;
  assert.equal(draw(first),2);
  assert.equal(data[regionStart],1);
  assert.equal(data[regionStart+2],4);
  assert.equal(cuts,initial);
  assert.equal(draw(second),1);
  assert.ok(cuts>initial);
  const next=cuts;
  second.environment=new T.Texture();
  draw(second);
  assert.ok(cuts>next);
  const sky=cuts;
  temporal.reset();
  assert.ok(cuts>sky);
});

test("a rigid assembly covers its swept bounds locally, a teleport keeps two small bounds",()=>{
  const m=new MotionRegions();
  const data=new Float32Array(regionStart+regionFloats);
  const box=new T.BoxGeometry(1,1,1);
  const from=new T.Matrix4();
  const to=new T.Matrix4().makeTranslation(0.4,0,0);
  m.begin();
  for(let i=0;i<30;i++)m.moved(box,from,to);
  m.append(data,2);
  assert.equal(data[regionStart],3);
  assert.equal(data[regionStart+3],1);
  assert.equal(m.incomplete,false);
  assert.ok(data[regionStart+15]<-1);
  m.begin();
  m.moved(box,from,to.makeTranslation(100,0,0));
  m.append(data,0);
  assert.equal(data[regionStart],2);
  assert.equal(data[regionStart+8],100);
  assert.ok(data[regionStart+7]>-2);
  m.append(data,regionCapacity);
  assert.equal(m.incomplete,true);
  assert.equal(data[regionStart+1],1);
  assert.equal(data[regionStart],regionCapacity);
});
