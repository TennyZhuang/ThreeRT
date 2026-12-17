// Separate the cost of animating a stream from the JS bytes of the
// secondary geometry. Run after vfx-test, outside the pixel gates.
/// <reference types="@webgpu/types" />
import * as T from "three/webgpu";
import { Fn,float,instanceIndex,instancedArray,instancedBufferAttribute,uniform,uv,vec2,vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __native: {sys:{exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
const percentile=(a:number[],q:number)=>+a.slice().sort((x,y)=>x-y)[Math.floor(a.length*q)].toFixed(3);
async function main() {
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const device=(r.backend as unknown as {device:GPUDevice}).device;
  let errors=0;
  device.addEventListener("uncapturederror",()=>errors++);
  const pass=createHybridPass(r,{shadows:false,aoSamples:0,reflectionSamples:1,reflectionMode:"hardware",
    denoiser:"off",rayScale:1,diffuseSamples:0,diagnostics:false});
  const camera=new T.OrthographicCamera(-4,4,2.5,-2.5,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  const mirror=new T.Mesh(new T.PlaneGeometry(11,11),new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  scene.add(mirror);
  for (const n of [256,4096,16384,65536]) {
    const width=Math.sqrt(n);
    for (const path of ["cpu","gpu","static"]) {
      const m=new T.SpriteNodeMaterial({side:T.DoubleSide,depthWrite:false,transparent:true});
      const offset=uniform(0);
      const cpu=new T.InstancedBufferAttribute(new Float32Array(n*3),3);
      const gpu=instancedArray(n,"vec3");
      const move=Fn(()=>{
        const k=float(instanceIndex);
        gpu.element(instanceIndex).assign(vec3(k.mod(width).div(width).sub(.5).mul(7).add(offset),
          k.div(width).floor().div(width).sub(.5).mul(4),0));
      })().compute(n);
      m.positionNode=path==="gpu"?gpu.toAttribute():instancedBufferAttribute(cpu,"vec3");
      m.scaleNode=vec2(3/width);
      m.opacityNode=uv().sub(.5).length().mul(-2).add(1).saturate();
      const batch=new T.Sprite(m);
      batch.count=n;
      batch.position.z=4;
      batch.frustumCulled=false;
      batch.userData.threeRTEffect=true;
      scene.add(batch);
      const submit:number[]=[],end:number[]=[],motion:number[]=[];
      for (let j=0;j<52;j++) {
        await next();
        const start=performance.now();
        offset.value=.15*Math.sin(j*.3);
        if (path==="gpu") r.compute(move);
        else if (path==="cpu" || j===0) {
          for(let i=0;i<n;i++)cpu.setXYZ(i,(i%width/width-.5)*7+offset.value,(Math.floor(i/width)/width-.5)*4,0);
          cpu.needsUpdate=true;
        }
        const placed=performance.now();
        pass.render(scene,camera);
        const issued=performance.now();
        await device.queue.onSubmittedWorkDone();
        if (j>=12) {
          end.push(performance.now()-start);
          motion.push(placed-start);
          submit.push(issued-placed);
        }
      }
      const s=pass.stats;
      if (errors || !s.active || s.effectInstances!==n || s.particleBatches!==1 || s.instances!==2 ||
          (path==="gpu" && s.particleUploadBytes>512) || (path==="static" && (s.particleUploadBytes || s.computedParticles))) {
        throw Error(JSON.stringify(s));
      }
      console.log("SCALE",path,n,s.instances,s.particleUploadBytes,s.blasBuilds,percentile(motion,.5),
        percentile(submit,.5),percentile(end,.5),percentile(end,.95),end.length);
      scene.remove(batch);
      m.dispose();
      cpu.dispose();
      gpu.value.dispose();
    }
  }
  pass.dispose();r.dispose();
  console.log("vfx scale checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
