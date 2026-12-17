// Native r187 soft-particle graph. Moving the opaque depth plane changes
// the reflected coverage without changing any of the sprites' properties.
/// <reference types="@webgpu/types" />
import * as T from "three/webgpu";
import { billboarding, float, instanceIndex, range, shapeCircle, uniform, vec3 } from "three/tsl";
import { softParticles } from "three/addons/tsl/utils/SoftParticles.js";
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
  const pass=createHybridPass(r,{shadows:false,aoSamples:0,reflectionSamples:1,
    reflectionMode:"hardware",denoiser:"off",rayScale:1,diffuseSamples:0,diagnostics:true,effects:"world"});
  const camera=new T.PerspectiveCamera(46,innerWidth/innerHeight,.05,40);
  camera.position.z=2;
  const scene=new T.Scene();
  scene.background=new T.Color(0);
  const mirror=new T.Mesh(new T.PlaneGeometry(11,11),new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  const gap=uniform(1);
  const smoke=new T.SpriteNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide});
  smoke.opacityNode=softParticles({opacity:shapeCircle() as T.Node<"float">,distance:gap,contrast:2});
  smoke.colorNode=vec3(.05,.25,1);
  smoke.vertexNode=billboarding({horizontalRotation:true});
  const cloud=new T.Sprite(smoke);
  cloud.position.z=4;
  cloud.scale.setScalar(2.5);
  cloud.frustumCulled=false;
  const m=new T.SpriteNodeMaterial({color:0xff6300,depthWrite:false,side:T.DoubleSide});
  m.rotationNode=float(instanceIndex).mul(.7);
  m.positionNode=range(new T.Vector3(-3,-1,0),new T.Vector3(-2,1,0));
  m.scaleNode=range(.4,.75);
  m.opacityNode=shapeCircle();
  const dots=new T.Sprite(m);
  dots.position.z=4;
  dots.count=18;
  dots.frustumCulled=false;
  const plane=new T.Mesh(new T.PlaneGeometry(16,9),new T.MeshBasicMaterial({side:T.DoubleSide,color:0}));
  scene.add(mirror,cloud,dots,plane);
  async function draw(name:string,z:number){
    plane.position.z=z;
    await next();
    pass.render(scene,camera);
    const s=pass.stats;
    check(s.active && s.effectInstances===19 && s.particleBatches===2 && !s.fallbackMaterials,JSON.stringify(pass.diagnostics));
    const row=pass.diagnostics?.draws.find(d=>d.objectId===cloud.id);
    check(row?.compiled.includes("vertexNode") && row?.compiled.includes("opacityNode"),JSON.stringify(row));
    __native.sys.shot(__THREERT_SHOT_DIR__+"/vfx-soft-"+name+".png");
  }
  await pass.compileAsync(scene,camera);
  await draw("far",5.2);
  await draw("middle",4.5);
  await draw("edge",4.05);
  gap.value=.2;
  await draw("contrast",4.05);
  await draw("hidden",3.6);
  // The mirror remains inside the camera frustum. The reflected segment
  // to the particles is 1,600 world units long, beyond the shadow limit.
  scene.scale.setScalar(400);
  camera.position.z=800;
  camera.near=20;
  camera.far=1200;
  camera.updateProjectionMatrix();
  gap.value=400;
  await draw("short",4.5);
  camera.far=8000;
  camera.updateProjectionMatrix();
  await draw("large",4.5);
  await next();
  pass.dispose();r.dispose();
  console.log("soft particle checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
