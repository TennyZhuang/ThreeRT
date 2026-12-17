// A world-space density field generated entirely on the GPU, and a
// three-channel coordinate check on a separately supplied static 3D texture.
/// <reference types="@webgpu/types" />
import * as T from "three/webgpu";
import {Fn, float, instanceIndex, texture3D, textureStore, uvec3, uniform, vec3, vec4} from "three/tsl";
import {createHybridPass} from "@threert/three/hybrid";
declare const __threertGpuCanvas:HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__:string;
declare const __native:{sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(v:unknown,msg:string){if(!v)throw Error(msg)}

async function main(){
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const pass=createHybridPass(r,{effects:"world",shadows:false,aoSamples:0,reflectionSamples:1,reflectionMode:"hardware",
    lightRadius:0,denoiser:"off",rayScale:1,diffuseSamples:0,diagnostics:true});
  const camera=new T.OrthographicCamera(-4,4,2.5,-2.5,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  scene.background=new T.Color(0);
  const mirror=new T.Mesh(new T.PlaneGeometry(11,11),new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  const values=new Uint8Array(8*8*8);
  for(let i=0;i<values.length;i++)values[i]=(i>>6)<4?255:0;
  const density=new T.Data3DTexture(values,8,8,8);
  density.format=T.RedFormat;
  density.needsUpdate=true;
  const dye=new T.Storage3DTexture(8,8,8);
  dye.type=T.HalfFloatType;
  dye.minFilter=dye.magFilter=T.LinearFilter;
  const other=new T.Storage3DTexture(8,8,8);
  other.type=T.HalfFloatType;
  other.minFilter=other.magFilter=T.LinearFilter;
  const dyeNode=texture3D(dye);
  const change=uniform(0);
  const fill=Fn(()=>{
    const x=instanceIndex.mod(8),y=instanceIndex.div(8).mod(8),z=instanceIndex.div(64);
    textureStore(other,uvec3(x,y,z),vec4(0,0,1,1)).toWriteOnly();
    textureStore(dye,uvec3(x,y,z),vec4(change,change.oneMinus(),float(y).div(7),1)).toWriteOnly();
  })().compute(512);
  const volume=new T.VolumeNodeMaterial();
  volume.blending=T.AdditiveBlending;
  volume.steps=10;
  volume.offsetNode=float(.5);
  volume.scatteringNode=()=>vec3(0);
  Object.assign(volume,{scatteringEmissiveNode:({positionRay}:{positionRay:T.Node<"vec3">})=>{
    const p=positionRay.sub(vec3(2,0,4)).mul(.5).add(.5);
    return dyeNode.sample(p).level(float(0)).rgb.mul(46);
  }});
  const cloud=new T.Mesh(new T.BoxGeometry(2,2,2),volume);
  cloud.position.set(2,0,4);
  const mat=new T.VolumeNodeMaterial();
  mat.steps=8;
  mat.offsetNode=float(.5);
  mat.blending=T.AdditiveBlending;
  mat.scatteringNode=()=>vec3(0);
  Object.assign(mat,{scatteringEmissiveNode:({positionRay}:{positionRay:T.Node<"vec3">})=>{
    const p=positionRay.sub(vec3(-2,0,4)).mul(.5).add(.5);
    return vec3(56,0,0).mul(texture3D(density,p,0).r);
  }});
  const smoke=new T.Mesh(new T.BoxGeometry(2,2,2),mat);
  smoke.position.set(-2,0,4);
  // One field is ready, the other hasn't loaded. No unused view may
  // leak into the auto layout. The same graph must recover on its own.
  const late=new T.Data3DTexture(new Uint8Array(0),0,0,0);
  late.format=T.RedFormat;
  const deferred=mat.clone();
  deferred.steps=8;
  deferred.offsetNode=float(.5);
  deferred.scatteringNode=()=>vec3(0);
  Object.assign(deferred,{scatteringEmissiveNode:({positionRay}:{positionRay:T.Node<"vec3">})=>{
    const p=positionRay.sub(vec3(-2,0,4)).mul(.5).add(.5);
    return vec3(56,0,0).mul(texture3D(density,p,0).r.mul(texture3D(late,p,0).r));
  }});
  scene.add(mirror,smoke,cloud);
  r.compute(fill);
  await pass.compileAsync(scene,camera);
  for(const [i,name] of ["green","red","one","empty","back","pending","ready","swap","restore"].entries()) {
    await next();
    change.value=i===1?1:0;
    smoke.visible=i!==2&&i!==3;
    cloud.visible=(i!==3&&i<5)||i>=7;
    if(i>=7){
      smoke.material=mat;
      dyeNode.value=i===7 ? other : dye;
    }
    if(i===5)smoke.material=deferred;
    if(i===6){
      late.image={data:new Uint8Array(8*8*8).fill(255),width:8,height:8,depth:8};
      late.needsUpdate=true;
    }
    r.compute(fill);
    pass.render(scene,camera);
    const s=pass.stats;
    const missing=Number(i===5);
    const count=Number(smoke.visible)+Number(cloud.visible)-missing;
    const maps=count+Number(i===6);
    check(s.active && s.skippedTextures===missing && !s.textureCopies && s.volumes===count &&
      s.sampledTextures===maps && s.volumeTextures===maps && s.skippedVolumes===missing,
      JSON.stringify({s,report:pass.diagnostics}));
    if(i===1||i>=7)check(!s.blasBuilds&&!s.tlasBuilt,"density change rebuilt acceleration structures");
    __native.sys.shot(__THREERT_SHOT_DIR__+"/vfx-fields-"+name+".png");
  }
  await next();
  pass.dispose();density.dispose();late.dispose();dye.dispose();other.dispose();r.dispose();
  console.log("3D texture checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
