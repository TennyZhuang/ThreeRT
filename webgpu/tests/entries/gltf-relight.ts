// Optional external-asset transfer check. Supply ORCA BistroExterior.gltf
// and its referenced files under /bistro. No assets are bundled here.
import * as T from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

declare const __native: {sys:{shot(name:string):void}};
const test=(globalThis as typeof globalThis & {bistroTest?:boolean}).bistroTest;
const r=new T.WebGPURenderer({antialias:false});
await r.init();
r.setSize(innerWidth,innerHeight);
r.toneMapping=T.AgXToneMapping;
r.toneMappingExposure=1.19;
const scene=new T.Scene();
const gltf=await new GLTFLoader().loadAsync("/bistro/BistroExterior.gltf");
gltf.scene.traverse((m)=>{
  if(m instanceof T.Mesh) m.castShadow=m.receiveShadow=true;
});
scene.add(gltf.scene);
const camera=new T.PerspectiveCamera(33.97,innerWidth/innerHeight,0.05,1000);
camera.position.set(24.823,3.161,-61.648);
camera.lookAt(21.639,2.578,-52.187);
const data=new Uint8Array(128*64*4);
for (let i=0;i<data.length;i+=4) {
  const y=Math.floor(i/512)/63;
  const h=Math.sin((1-y)*Math.PI);
  data.set([48+130*h,79+109*h,151+64*h,255],i);
}
const sky=new T.DataTexture(data,128,64);
sky.mapping=T.EquirectangularReflectionMapping;
sky.minFilter=sky.magFilter=T.LinearFilter;
sky.needsUpdate=true;
scene.background=scene.environment=sky;
const sun=new T.DirectionalLight(0xffe6c1,5);
sun.position.set(9,12,-8);
sun.castShadow=true;
sun.shadow.autoUpdate=false;
scene.add(sun);
const source=new T.PointLight(0xffb16f,0,9);
source.position.set(21.639,3.2,-52.187);
source.castShadow=true;
source.shadow.autoUpdate=false;
scene.add(source);
let frame=0;
await r.setAnimationLoop(()=>{
  const step=Math.floor(frame/22)%4;
  scene.backgroundIntensity=scene.environmentIntensity=step===0?1.05:0.13;
  sun.intensity=step===0?5:0;
  source.intensity=step>1?110:0;
  source.position.x=step===3?24.6:21.639;
  r.render(scene,camera);
  if(test && frame%22===20) {
    const stats=(r as typeof r & {getHybridStats():Record<string,unknown>}).getHybridStats();
    console.log("ORCA",frame,JSON.stringify(stats));
    if(!stats.active||!stats.tracedSky||stats.reflectionMode!=="hardware")throw Error("Missing native lighting");
    __native.sys.shot("../view"+step+".png");
  }
  frame++;
});
