// Identical world trajectories through a rigid transform, a bone and a
// morph target. A color gradient exposes a stale vector after a sudden stop.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native:{sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok:unknown,msg:string){ if(!ok)throw Error(msg); }

async function main() {
  const renderer=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  renderer.setSize(innerWidth,innerHeight,false);
  await renderer.init();
  const camera=new T.PerspectiveCamera(46,innerWidth/innerHeight,.1,45);
  camera.position.set(0,1.45,6.75);
  camera.lookAt(0,-.35,0);
  const scene=new T.Scene();
  scene.background=new T.Color(0);
  const floor=new T.Mesh(new T.PlaneGeometry(28,24),new T.MeshStandardMaterial({metalness:1,roughness:.045}));
  floor.rotation.x=-Math.PI/2;
  scene.add(floor);
  const trajectory=[-.55,.38,.38,.38,-.48,.22];
  const material=new T.MeshBasicMaterial({vertexColors:true});
  const pass=createHybridPass(renderer,{shadows:false,aoSamples:0,reflectionSamples:2,
    reflectionMode:"hit-reuse",reflectionCounters:true,denoiser:"off"});
  for(const kind of ["rigid","bone","morph","instance"]) {
    const g=new T.BoxGeometry(1.6,1.4,.3,6,4,1);
    const p=g.attributes.position;
    const shift=new T.Float32BufferAttribute(new Float32Array(3*p.count),3);
    const colors=shift.clone();
    const weights=new T.Float32BufferAttribute(new Float32Array(4*p.count),4);
    for(let i=0;i<p.count;i++) {
      weights.setXYZW(i,1,0,0,0);
      shift.setXYZ(i,1,.1,.25);
      colors.setXYZ(i,.5+.58*p.getX(i),.5+.67*p.getY(i),.5-.46*p.getX(i));
    }
    g.setAttribute("color",colors);
    const bone=new T.Bone();
    const instanced=kind==="instance";
    if(kind==="morph" || instanced) {
      g.morphTargetsRelative=true;
      g.morphAttributes.position=[shift];
    }
    const source=new T.Mesh(g,material);
    const panel=kind==="bone" ? new T.SkinnedMesh(g,material) :
      instanced ? new T.InstancedMesh(g,material,1) : source;
    panel.frustumCulled=false;
    if(panel instanceof T.SkinnedMesh) {
      g.setAttribute("skinIndex",new T.Uint16BufferAttribute(new Uint16Array(4*p.count),4));
      g.setAttribute("skinWeight",weights);
      panel.add(bone);
      panel.bind(new T.Skeleton([bone]));
    }
    scene.add(panel);
    const place=(x:number)=>{
      panel.position.set(.25*x,1.19,-1);
      if(kind==="rigid") panel.position.add(new T.Vector3(x,.1*x,.25*x));
      else if(kind==="bone") bone.position.set(x,.1*x,.25*x);
      else {
        source.morphTargetInfluences![0]=x;
        if(panel instanceof T.InstancedMesh) {
          panel.setMorphAt(0,source);
          panel.morphTexture!.needsUpdate=true;
        }
      }
    };
    place(trajectory[0]);
    await pass.compileAsync(scene,camera);
    for(const [i,x] of trajectory.entries()) {
      place(x);
      await next();
      pass.render(scene,camera);
      const s=pass.stats;
      const counters=await pass.readReflectionCounters();
      console.log("pose history",kind,i,counters?.reusedHits,s.historyFrames,s.deformedVertices);
      check(s.active && counters && (i ? counters.reusedHits>4000 : !counters.reusedHits),"history "+kind+i);
      if(i>0 || kind!=="rigid") check(s.historyFrames>1,"unexpected history reset");
      if(i>0 && x===trajectory[i-1]) {
        check(!s.deformedVertices && !s.deformationUploadBytes && !s.blasBuilds,"stopped pose rebuilt "+kind);
      }
      __native.sys.shot(__THREERT_SHOT_DIR__+"/pose-"+kind+i+".png");
    }
    // Replacing an unrelated input invalidates any saved camera radiance
    // for the changed mesh, even though a motion vector is still available.
    colors.setXYZ(0,1,1,1);
    colors.needsUpdate=true;
    await next();
    pass.render(scene,camera);
    check((await pass.readReflectionCounters())?.reusedHits===0,"vertex color change "+kind);
    scene.remove(panel);
    g.dispose();
  }
  pass.dispose();renderer.dispose();
  console.log("pose history checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
