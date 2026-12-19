// One-pixel receivers over empty sky. A half-rate grid can miss an entire
// picket even though the rasterizer sees a front-facing surface.
import * as T from "three/webgpu";

declare const __native:{sys:{shot(file:string):void}};
const out=(globalThis as typeof globalThis & {testCoverage?:string}).testCoverage;
const renderer=new T.WebGPURenderer({antialias:false});
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.outputColorSpace=T.SRGBColorSpace;
renderer.toneMapping=T.NoToneMapping;
const scene=new T.Scene();
const camera=new T.OrthographicCamera(-innerWidth/2,innerWidth/2,innerHeight/2,-innerHeight/2,.1,50);
camera.position.z=10;
const space=new T.DataTexture(new Uint16Array(32*16*4).fill(T.DataUtils.toHalfFloat(.55)),32,16,T.RGBAFormat,T.HalfFloatType);
space.mapping=T.EquirectangularReflectionMapping;
space.needsUpdate=true;
scene.environment=space;
scene.background=new T.Color(0x171717);
const white=new T.MeshStandardMaterial({color:0xdcdcdc,roughness:1});
const black=new T.MeshStandardMaterial({color:0,roughness:1});
const row=new T.Group();
const slat=new T.PlaneGeometry(.94,innerHeight);
for(let i=1;i<innerWidth;i+=2) {
  const mesh=new T.Mesh(slat,i===65?black:white);
  mesh.position.x=i+.5-innerWidth/2;
  mesh.castShadow=mesh.receiveShadow=true;
  row.add(mesh);
}
scene.add(row);
const panel=new T.Mesh(new T.PlaneGeometry(innerWidth,innerHeight),white);
panel.receiveShadow=true;
scene.add(panel);
const active=renderer as T.WebGPURenderer & {
  getHybridStats():{active:boolean,tracedSky:boolean,rayWidth:number,coverageRepairBytes:number,radianceCache:boolean};
  setIndirectSpecularVisible(visible:boolean):void;
};
let tick=0;
await renderer.setAnimationLoop(()=>{
  row.visible=tick!==2;
  panel.visible=!row.visible;
  row.position.x=tick===1?1:0;
  active.setIndirectSpecularVisible(false);
  renderer.render(scene,camera);
  const s=active.getHybridStats();
  if(!s.active||!s.tracedSky)throw Error(JSON.stringify(s));
  console.log("coverage",tick,s.rayWidth,s.coverageRepairBytes);
  if(!tick)console.log("radiance cache",s.radianceCache);
  if(out)__native.sys.shot(out+"/"+tick+".png");
  tick++;
});
