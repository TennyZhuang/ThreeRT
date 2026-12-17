// A moving camera sees patterns behind it through a static mirror. The
// receiver, its virtual image and the animated foreground move at different
// speeds. Compare against independent, non-accumulated draws of each pose.
import * as T from "three/webgpu";
import { step, uv, vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));

async function main() {
  const r = new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const scene = new T.Scene();
  scene.background = new T.Color(0);
  const camera = new T.PerspectiveCamera(48,innerWidth/innerHeight,.1,30);
  camera.position.z=3;
  const mirror = new T.Mesh(new T.PlaneGeometry(9,6),new T.MeshStandardMaterial({metalness:1,roughness:.04}));
  const mat = new T.MeshBasicNodeMaterial({side:T.DoubleSide});
  const bars = step(.6,uv().x.mul(46).fract());
  const thin = step(.93,uv().y.mul(21).add(uv().x.mul(4)).fract());
  mat.colorNode=vec3(bars.add(thin),thin.mul(.8).add(.03),bars.oneMinus().mul(.76));
  const poster = new T.Mesh(new T.PlaneGeometry(18,11),mat);
  poster.position.z=6;
  const box = new T.Mesh(new T.BoxGeometry(2.3,2,1),new T.MeshBasicMaterial({color:0x1affaa}));
  box.position.set(-1.4,0,4.2);
  scene.add(mirror,poster,box);
  const common={shadows:false,aoSamples:0,reflectionMode:"hardware"} as const;
  const ref=createHybridPass(r,{...common,rayScale:1,reflectionSamples:32,raySampling:"sobol",denoiser:"off"});
  const pose=(i:number)=>{
    camera.position.x=i*.032;
    box.position.x=-1.4+(i>3?1.7:0);
  };
  const shot=(name:string)=>__native.sys.shot(__THREERT_SHOT_DIR__+"/reproject-"+name+".png");
  for(const i of [0,1,4,7]) {
    pose(i);await next();ref.render(scene,camera);shot("ref-"+i);
  }
  for (const raySampling of ["sobol","adaptive"] as const) {
    for(const rayScale of [1,.5] as const) {
      const pass=createHybridPass(r,{...common,rayScale,reflectionSamples:4,raySampling,denoiser:"temporal"});
      const prefix=raySampling+(rayScale===1?"-full-":"-half-");
      for(let i=-12;i<=7;i++){
        pose(Math.max(i,0));await next();pass.render(scene,camera);
        if(!pass.stats.active || i>0 && pass.stats.historyFrames<=1)throw Error("unexpected reset on smooth motion");
        if([-1,0,1,4,7].includes(i))shot(prefix+i);
      }
      await next();pass.resetHistory();pass.render(scene,camera);shot(prefix+"reset");
      await next();pass.dispose();
    }
  }
  ref.dispose();r.dispose();
  console.log("mirror reprojection checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
