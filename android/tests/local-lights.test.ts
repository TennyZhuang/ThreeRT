import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as T from 'three/webgpu';
import {installLighting} from '../runtime/lighting.ts';
import {installLocalLights,localLightBudget} from '../runtime/local-lights.ts';

const register=installLighting({preset:'high',adaptive:true});
register('isPointLight',T.PointLight);
register('isSpotLight',T.SpotLight);

test('the same view can change point lights without changing pipeline identity or the source',()=>{
  const limit=localLightBudget();
  const camera=new T.PerspectiveCamera();
  const a=new T.PointLight(0x223344,7,100,2),b=new T.PointLight(0xffbb99,5,.1,1);
  b.position.set(3,-2,12);b.updateMatrixWorld();
  const lights:T.Light[]=[a];
  limit(lights,camera,1);
  const slot=lights[0] as T.PointLight;
  assert.notEqual(slot,a);
  assert.equal(slot.intensity,7);
  lights.splice(0,lights.length,b);
  limit(lights,camera,1);
  assert.equal(lights[0],slot);
  assert.deepEqual(slot.color,b.color);
  assert.equal(slot.distance,b.distance);
  assert.equal(slot.decay,b.decay);
  assert.deepEqual(slot.matrixWorld,b.matrixWorld);
  assert.notEqual(slot.matrixWorld,b.matrixWorld);
  lights.length=0;
  limit(lights,camera,1);
  assert.equal(lights[0],slot);
  assert.equal(slot.intensity,0);
  assert.equal(a.intensity,7);
  assert.equal(b.intensity,5);
  const separate=[a];limit(separate,camera,1);
  assert.notEqual(separate[0],slot);
});

test('caps work in both directions, including zero, without guessing at authored distances',()=>{
  const limit=localLightBudget();
  const camera=new T.PerspectiveCamera();
  const ambient=new T.AmbientLight(),shadow=new T.SpotLight(),sun=new T.DirectionalLight();
  const bright=new T.PointLight(0x222233,12,200),dim=new T.PointLight(0x223344,1,0.7);
  shadow.castShadow=true;
  const source=[sun,dim,ambient,shadow,bright],lights=source.slice();
  for(const cap of [undefined,1,2,0,3,0,undefined]){
    lights.splice(0,lights.length,...source);
    limit(lights,camera,cap);
    assert.ok(lights.includes(sun)&&lights.includes(ambient));
    if(cap===undefined){assert.deepEqual(lights,source);continue;}
    assert.equal(lights.length,2+cap);
    assert.equal(lights.includes(shadow),cap>=1);
    if(cap>=2)assert.ok(lights.some(l=>l.intensity===12));
  }
});

test('shadow maps, custom lights and node graphs keep their identity',()=>{
  class Subclass extends T.PointLight {}
  const limit=localLightBudget();
  const shadow=new T.PointLight(),custom=new Subclass(),node=new T.PointLight();
  shadow.castShadow=true;
  Object.assign(node,{colorNode:{}});
  const list=[shadow,custom,node];
  limit(list,undefined,3);
  assert.equal(list[0],shadow);assert.equal(list[1],custom);assert.equal(list[2],node);
});

test('spot slots track target, angle and penumbra without retaining a moving target',()=>{
  const limit=localLightBudget();
  const a=new T.SpotLight(0xccffaa,3,40,.71,.2,1);
  const b=new T.SpotLight(0xccddaa,1,28,.63,.4,2);
  const off=new T.SpotLight(0xccddff,0);
  const lights:T.Light[]=[off,a,b];
  limit(lights,undefined,2);
  const slot=lights[0] as T.SpotLight;
  assert.equal(lights.length,2);
  assert.notEqual(slot,a);
  b.target.position.set(4,3,8);
  b.target.updateMatrixWorld();
  lights.splice(0,2,b,off);
  limit(lights,undefined,2);
  assert.equal(slot,lights[0]);
  assert.notEqual(slot.target,b.target);
  assert.deepEqual(slot.target.matrixWorld,b.target.matrixWorld);
  assert.equal(slot.angle,b.angle);
  assert.equal(slot.penumbra,b.penumbra);
  assert.equal(slot.decay,b.decay);
  assert.equal(lights[1].intensity,0);
  b.map=new T.Texture();
  lights.splice(0,2,b);
  limit(lights,undefined,1);
  assert.deepEqual(lights,[b]);
});

test('temporary cameras sharing the same LightsNode keep their program key',()=>{
  const owner={},limit=localLightBudget();
  const a=[new T.PointLight(0xdd2222,3)],b=[new T.PointLight(0xff2222,4)];
  limit(a,new T.PerspectiveCamera(),1,owner);
  limit(b,new T.PerspectiveCamera(),1,owner);
  assert.equal(a[0],b[0]);
  assert.equal(a[0].intensity,4);
});

test('a first flash in an existing light only updates uniforms',()=>{
  const list=[new T.PointLight(0xffffff,0)],original=list[0],limit=localLightBudget();
  limit(list,null,2);
  const prior=list[0];
  original.intensity=4;
  list[0]=original;
  limit(list,null,2);
  assert.equal(list[0],prior);
  assert.equal(list[0].intensity,4);
});

test('profiled compilation and display share the same slots as mixed lights trade places',()=>{
  const camera=new T.PerspectiveCamera(),scene=new T.Scene(),lightsNode={};
  const pipeline={finishRenderList:(list:any)=>list.lightsArray as T.Light[]};
  const renderer:any={drawingPipeline:pipeline};
  const policy:any={levels:[{localLights:3},{localLights:1},{}]};
  policy.current=policy.levels[0];
  installLocalLights(renderer,policy);
  installLocalLights(renderer,policy);
  const spot=new T.SpotLight(0xffffff,.1);
  const keys=[1,2,3].map(x=>new T.PointLight(0xffffff,x));
  const source=[spot,...keys];
  const run=()=>pipeline.finishRenderList({lightsNode,camera,scene,lightsArray:source.slice()});
  const first=run();
  assert.equal(first.length,3);
  assert.ok(first.some(x=>x instanceof T.SpotLight));
  assert.deepEqual(first.map(x=>x.intensity).sort(),[.1,2,3]);
  const before=new T.LightsNode().setLights(first).customCacheKey();
  assert.notEqual(new T.LightsNode().setLights([...first].reverse()).customCacheKey(),before);
  spot.intensity=8;
  const second=run();
  assert.deepEqual(second,first);
  assert.equal(new T.LightsNode().setLights(second).customCacheKey(),before);
  assert.deepEqual(second.map(x=>x.intensity).sort(),[2,3,8]);
  policy.current=policy.levels[1];
  assert.deepEqual(run().map(x=>x.intensity),[8]);
  policy.current=policy.levels[2];
  assert.deepEqual(run(),source);
  policy.current=policy.levels[0];
  renderer.xr={isPresenting:true};
  assert.deepEqual(run(),source);
  assert.deepEqual(source.map(x=>x.intensity),[8,1,2,3]);
});

test('reserving a light type never displaces a selected shadow caster',()=>{
  const sun=new T.PointLight(0xffffff,.01);
  sun.castShadow=true;
  const arr=[new T.SpotLight(0xffffff,1),new T.PointLight(0xffffff,5),sun];
  localLightBudget()(arr,null,2);
  assert.equal(arr[0],sun);
  assert.equal(arr[1].intensity,5);
});
