// A beam crosses a black backdrop. The narrow shutter blocks transport
// between a light and the sampled air, while leaving the camera unobstructed.
import * as T from "three/webgpu";

declare const __native: {sys: {shot(name:string):void}};
const capture=(globalThis as typeof globalThis & {fogTest?:{directory:string;stride:number}}).fogTest;
const renderer=new T.WebGPURenderer({antialias:false});
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping=T.AgXToneMapping;
renderer.toneMappingExposure=1.19;
const scene=new T.Scene();
const camera=new T.PerspectiveCamera(45,innerWidth/innerHeight,0.06,40);
camera.position.set(0,1.4,5);
camera.lookAt(0,1.4,0);
scene.fog=new T.FogExp2(0,0.126);
const fog={albedo:0.86,anisotropy:0.21};
scene.userData.threeRTFogScattering=fog;
const black=new T.MeshStandardMaterial({color:0,metalness:1,roughness:0.98});
function box(x:number,y:number,z:number,w:number,h:number,d:number) {
  const m=new T.Mesh(new T.BoxGeometry(w,h,d),black);
  m.castShadow=m.receiveShadow=true;
  m.position.set(x,y,z);
  scene.add(m);
  return m;
}
box(0,1.4,-3,20,10,0.1);
const shutter=box(-0.20,1.4,0,0.1,2.8,3.5);
const lamp=new T.SpotLight(0xffc691,140,11,0.178,0.77,2);
lamp.userData.radius=0.064;
lamp.castShadow=true;
lamp.shadow.autoUpdate=false;
lamp.target.position.set(3,1.4,0.45);
scene.add(lamp,lamp.target);
const stats=renderer as T.WebGPURenderer & {getHybridStats?:()=>Record<string,unknown>};
let frame=0;
const stride=capture?.stride??84;
await renderer.setAnimationLoop(()=>{
  const step=Math.floor(frame/stride)%6;
  lamp.position.set(step<4?-2.6:-4.7,1.4,0);
  shutter.position.y=step===2||step===5?1.4:6;
  fog.albedo=step===0?0:0.86;
  lamp.intensity=step===3?0:140;
  renderer.render(scene,camera);
  if(capture && frame%stride===stride-2) {
    const s=stats.getHybridStats?.();
    if(!s?.active || !s.fogScattering || s.skippedMeshes || s.rasterReason) throw Error(JSON.stringify(s));
    const pos=lamp.position.clone().project(camera);
    if(step>=4 && pos.x>=-1) throw Error("The source must be outside the view");
    __native.sys.shot(capture.directory+"/0"+step+".png");
    console.log("beam",step,pos.x,s.movingInstances,s.fogScattering);
  }
  frame++;
});
