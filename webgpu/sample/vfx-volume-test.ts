// Test bounded volume marching with the entire field behind the camera.
/// <reference types="@webgpu/types" />
import * as T from "three/webgpu";
import { float, lights, mx_noise_float, screenUV, uniform, vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(v:unknown,reason:string){if(!v)throw Error(reason)}

async function main(){
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const pass=createHybridPass(r,{shadows:false,aoSamples:0,reflectionSamples:1,lightRadius:0,
    reflectionMode:"hardware",denoiser:"off",rayScale:1,diffuseSamples:0,diagnostics:true,effects:"world"});
  const camera=new T.OrthographicCamera(-4,4,2.5,-2.5,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  scene.background=new T.Color(0);
  const mirror=new T.Mesh(new T.PlaneGeometry(11,11),new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  const phase=uniform(0);
  const light=new T.PointLight(0xffffff,18,4,2);
  light.position.set(-2,0,3.8);
  const m=new T.VolumeNodeMaterial();
  m.steps=16;
  m.offsetNode=float(.5);
  const cloudScattering=m.scatteringNode=({positionRay})=>vec3(0,.2,1).mul(phase).mul(
    mx_noise_float(positionRay.mul(1.4)).mul(.3).add(.8));
  const cloud=new T.Mesh(new T.BoxGeometry(2.5,2,1.2),m);
  cloud.position.set(-2,0,4);
  const flame=new T.VolumeNodeMaterial();
  flame.steps=8;
  flame.scatteringNode=()=>vec3(0);
  Object.assign(flame,{scatteringEmissiveNode:({positionRay}:{positionRay:T.Node<"vec3">}) =>
    vec3(44,6,0).mul(phase).mul(positionRay.y.mul(.4).add(.6))});
  const sphere=new T.Mesh(new T.SphereGeometry(1.2,24,16),flame);
  sphere.position.set(2,0,4);
  const block=new T.Mesh(new T.PlaneGeometry(9,6),new T.MeshBasicMaterial({side:T.DoubleSide,color:0}));
  block.position.z=3;
  block.visible=false;
  scene.add(mirror,cloud,sphere,light,block);
  async function draw(name:string,n=2,skipped=0){
    await next();
    pass.render(scene,camera);
    const s=pass.stats;
    check(s.active && s.volumes===n && s.skippedVolumes===skipped && !s.fallbackMaterials,JSON.stringify(pass.diagnostics));
    if(n===2)check(pass.diagnostics?.draws.find(d=>d.objectId===cloud.id)?.compiled.includes("scatteringNode"),"scatter");
    __native.sys.shot(__THREERT_SHOT_DIR__+"/vfx-volume-"+name+".png");
  }
  await pass.compileAsync(scene,camera);
  await draw("dark");
  phase.value=1;
  await draw("lit");
  check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt,"volume animation rebuilt geometry");
  m.lightsNode=lights([]);
  m.needsUpdate=true;
  await draw("unlit");
  m.lightsNode=lights([light]);
  m.needsUpdate=true;
  scene.remove(light);
  await draw("local");
  check(pass.diagnostics?.draws.find(d=>d.objectId===cloud.id)?.compiled.includes("lightsNode"),"local light");
  m.lightsNode=null;
  m.needsUpdate=true;
  scene.add(light);
  // The blocker is edge-on to the orthographic mirror rays. Only the
  // light-to-sample segments on its left can cross it. Do not confuse
  // this test with the front-facing ray truncation just below.
  light.castShadow=true;
  block.rotation.y=Math.PI/2;
  block.position.set(-2.35,0,4);
  block.visible=true;
  await draw("clear-path");
  block.castShadow=true;
  await draw("shadow-path");
  block.castShadow=light.castShadow=false;
  block.rotation.y=0;
  block.position.set(0,0,3);
  await draw("slice");
  block.position.z=2.5;
  await draw("blocked");
  block.visible=false;
  // The emitted flame should be blue-filtered only when it is behind
  // the cloud. Swap traversal order with the two bounds unchanged.
  m.lightsNode=lights([light]);
  scene.remove(light);
  light.position.z=5.8;
  cloud.position.z=6;
  m.scatteringNode=()=>vec3(.4,.2,1);
  m.needsUpdate=true;
  sphere.position.set(-2,0,8);
  await draw("behind");
  scene.add(cloud);
  await draw("behind-reversed");
  sphere.position.z=6;
  await draw("overlap");
  scene.add(sphere);
  await draw("overlap-reversed");
  sphere.position.z=4;
  await draw("ahead");
  sphere.position.x=2;
  cloud.position.z=4;
  m.lightsNode=null;
  scene.add(light);
  light.position.z=3.8;
  m.scatteringNode=cloudScattering;
  m.offsetNode=screenUV.x;
  m.needsUpdate=true;
  await draw("jitter");
  check(pass.diagnostics?.draws.find(d=>d.objectId===cloud.id)?.issues.some(i=>i.slot==="offsetNode"),"jitter fallback");
  m.scatteringNode=()=>vec3(screenUV,1);
  m.needsUpdate=true;
  await draw("skip",1,1);
  sphere.visible=false;
  await draw("empty",0,1);
  await next();
  pass.dispose();r.dispose();
  console.log("volume graph checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
