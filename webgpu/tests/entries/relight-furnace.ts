// A uniform hemisphere over a matte plane has no isolated bright paths.
// Scale the environment and compensate exposure. A per-ray clamp would
// turn the entire plane dark, including the last texels at the border.
import * as T from "three/webgpu";

declare const __native: {sys:{shot(path:string):void}};
const test=(globalThis as typeof globalThis & {furnaceTest?:{directory:string;stride:number}}).furnaceTest;
const renderer=new T.WebGPURenderer({antialias:false});
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping=T.AgXToneMapping;
const controls=renderer as T.WebGPURenderer & {
  getHybridStats?:()=>Record<string,unknown>;
  setIndirectDiffuseVisible?:(show:boolean)=>void;
  setIndirectSpecularVisible?:(show:boolean)=>void;
};
const scene=new T.Scene();
const sky=new T.DataTexture(new Uint8Array(64*32*4).fill(255),64,32);
sky.minFilter=sky.magFilter=T.LinearFilter;
sky.mapping=T.EquirectangularReflectionMapping;
sky.needsUpdate=true;
scene.environment=sky;
const camera=new T.PerspectiveCamera(40,innerWidth/innerHeight,0.1,10);
camera.position.z=3;
const plane=new T.Mesh(new T.PlaneGeometry(20,20),new T.MeshStandardMaterial({color:0xbcbcbc,roughness:1}));
plane.castShadow=plane.receiveShadow=true;
scene.add(plane);
const stride=test?.stride??60;
let frame=0;
await renderer.setAnimationLoop(()=>{
  const step=Math.floor(frame/stride)%3;
  scene.environmentIntensity=step===0 ? 1 : 12;
  renderer.toneMappingExposure=1/scene.environmentIntensity;
  controls.setIndirectSpecularVisible?.(false);
  controls.setIndirectDiffuseVisible?.(step!==2);
  renderer.render(scene,camera);
  if(test && frame%stride===stride-2){
    const stats=controls.getHybridStats?.();
    if(!stats?.active || !stats.tracedSky) throw Error("Missing traced environment");
    __native.sys.shot(test.directory+"/0"+step+".png");
  }
  frame++;
});
