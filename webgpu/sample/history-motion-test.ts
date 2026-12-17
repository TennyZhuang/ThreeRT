// Reprojection based on the receiver alone cannot follow light through
// an animated translucent sheet. The sheet stays outside the camera.
import * as T from "three/webgpu";
import { step, uniform, uv, vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));

async function main(){
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const camera=new T.OrthographicCamera(-4,4,2.5,-2.5,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  scene.background=new T.Color(0);
  const mirror=new T.Mesh(new T.PlaneGeometry(12,8),new T.MeshStandardMaterial({metalness:1,roughness:.025}));
  const tint=new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,color:0xff3300,side:T.DoubleSide});
  const offset=uniform(0);
  const pattern=step(.5,uv().x.mul(12).add(offset).fract());
  tint.colorNode=vec3(pattern,.03,pattern.oneMinus());
  tint.opacityNode=uv().y.mul(.6).add(.3);
  const sheet=new T.Mesh(new T.PlaneGeometry(8,6),tint);
  sheet.position.z=4;
  scene.add(sheet,mirror);
  for(const raySampling of ["sobol","adaptive"] as const) {
    const options={rayScale:1,shadows:false,aoSamples:0,reflectionMode:"hardware",raySampling} as const;
    const pass=createHybridPass(r,{...options,reflectionSamples:4,denoiser:"temporal"});
    const ref=createHybridPass(r,{...options,raySampling:"sobol",reflectionSamples:32,denoiser:"off"});
    const shot=(n:string)=>__native.sys.shot(__THREERT_SHOT_DIR__+"/motion-"+raySampling+"-"+n+".png");
    offset.value=0;
    for(let j=0;j<12;j++){
      await next();pass.render(scene,camera);
      if(!pass.stats.active) throw Error("missing hardware path");
      if(j===10)shot("steady");
      if(j===11)shot("still");
    }
    offset.value=.15;
    await next();pass.render(scene,camera);shot("edit");
    if(pass.stats.tlasBuilt || pass.stats.blasBuilds || pass.stats.materialPrograms!==1)
      throw Error("history test changed the scene "+JSON.stringify(pass.stats));
    await next();pass.resetHistory();pass.render(scene,camera);shot("cold");
    await next();ref.render(scene,camera);shot("reference");
    await next();
    pass.dispose();ref.dispose();
  }
  r.dispose();console.log("reflection motion checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
