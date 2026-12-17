// Orbit 07. A standalone WebGPURenderer application, bundled by --entry.
// Space pauses, arrows orbit, C swaps the two probe lights. No asset server.
import * as T from "three/webgpu";
import { abs, cubeTexture, float, mix, normalView, positionGeometry, positionViewDirection,
  reflectVector, sin, texture, uniform, uv, vec3, vec4 } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";

const renderer = new T.WebGPURenderer({ antialias: false });
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
const scene = new T.Scene();
scene.name = "Orbit 07";
scene.background = new T.Color(0x030813);
scene.fog = new T.FogExp2(0x0e1a2e, 0.039);
const camera = new T.PerspectiveCamera(42, innerWidth/innerHeight, 0.05, 80);
const hdr = new T.RenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType,depthBuffer:true});
hdr.texture.userData.threeRTMainView = true;
const image = texture(hdr.texture);
const glow = bloom(image, 0.29, 0.38, 0.95);
const vignette = uv().sub(0.5).length().pow(2).mul(0.82).oneMinus();
const post = new T.RenderPipeline(renderer,vec4(image.rgb.add(glow.rgb).mul(vignette),1));
const pi = Math.PI;
const pulse = uniform(0);
const mint = 0x42ffef, peach = 0xff5220;

function lit(hex: number, strength = 1) {
  return new T.MeshBasicMaterial({ color: new T.Color(hex).multiplyScalar(strength) });
}
function alloy(hex: number, metalness: number, roughness: number) {
  return new T.MeshStandardMaterial({ color: hex, metalness, roughness });
}
function put(parent: T.Object3D, name: string, g: T.BufferGeometry, material: T.Material | T.Material[],
    x: number, y: number, z: number) {
  const mesh = new T.Mesh(g,material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.position.set(x,y,z);
  parent.add(mesh);
  return mesh;
}
const box = (parent: T.Object3D, name: string, m: T.Material, x: number,y: number,z: number,
    w: number,h: number,d: number) => put(parent,name,new T.BoxGeometry(w,h,d),m,x,y,z);
const cyan = lit(mint,4), copper = lit(peach,5.5), white = lit(0xfff5de,4);
const steel = alloy(0x556778,0.8,0.24), black = alloy(0x151c2a,0.72,0.3);
const brass = alloy(0xe0792f,0.7,0.25);

// Capture moving soft boxes into one GPU cube, independent of the main camera.
const lights = new T.Scene();
lights.background = new T.Color(0x142037);
const cube = new T.CubeRenderTarget(128,{ type:T.HalfFloatType, generateMipmaps:true,
  minFilter:T.LinearMipmapLinearFilter });
const studio = new T.CubeCamera(0.1,20,cube);
const panels = new T.Group();
lights.add(panels);
for (let i=0; i<12; i++) {
  const theta = i*pi/6;
  const m = [cyan,white,cyan,copper,copper,white][i%6];
  box(panels,"Softbox",m,4*Math.sin(theta),0,4*Math.cos(theta),i%3===1?0.3:1.4,6,0.12).rotation.y = theta;
}
box(panels,"Skylight",white,0,4,0,7,0.1,7);
const enamel = new T.MeshPhysicalNodeMaterial({ color: 0x091b42, roughness: 0.21, metalness: 0.64 });
enamel.name = "Polar lacquer";
const p = positionGeometry;
const band = sin(p.y.mul(4.1).add(p.x.mul(1.9)).add(pulse)).mul(0.5).add(0.5);
const edge = abs(positionViewDirection.dot(normalView)).oneMinus().pow(3);
enamel.colorNode = mix(vec3(0.006,0.016,0.055),vec3(0.02,0.15,0.19),band);
enamel.clearcoatNode = band.mul(0.62).add(0.37);
enamel.clearcoatRoughnessNode = float(0.082);
enamel.roughnessNode = band.mul(-0.16).add(0.27);
enamel.emissiveNode = cubeTexture(cube.texture,reflectVector).level(band.mul(1.3).add(0.7)).rgb
  .mul(edge.mul(0.38).add(0.075));

// Direct the eye to the center with repeating ribs, slits and floor lines.
scene.add(new T.HemisphereLight(0x9acaff,0x42505e,0.78));
function spot(hex: number, power: number, x: number, y: number, z: number) {
  const light = new T.PointLight(hex, power, 15, 2);
  light.castShadow = true;
  light.position.set(x,y,z);
  scene.add(light);
}
spot(0xffc081,58,2.9,4.8,2.6);
spot(0x48e9ff,46,-3.3,2.7,2.25);
spot(0xff592c,38,0.5,3.4,-1.85);
const mirror = alloy(0xb8c9e0,0.94,0.063);
put(scene,"Smoked mirror",new T.PlaneGeometry(34,30),mirror,0,0,0).rotation.x = -pi/2;
box(scene,"Rear wall",black,0,3.1,-5,23,7,0.28);
for (let j=-18; j<=18; j++) {
  const x = j*0.47;
  const depth = 0.24 + 0.45*(1+Math.cos(j*0.65));
  box(scene,"Baffle",steel,x,3,-4.8,0.088,6.6,depth);
  if (Math.abs(j)%4 === 1) box(scene,"Backlight",j<0?cyan:copper,x,1.3,-4.75+depth/2,0.035,2.6,0.032);
}
for (const sign of [-1,1]) {
  const lamp = sign<0 ? cyan : copper;
  for (let j=0; j<6; j++) {
    const x=sign*(3.96+j*0.86);
    const z=-1.9+j*0.68;
    box(scene,"Pier",black,x,3,z,0.4,6,0.7);
    if (j>0) box(scene,"Vertical bar",lamp,x-sign*0.215,2.55,z+0.38,0.055,4.9,0.04);
    for (let k=0; k<3; k++) box(scene,"Collar",steel,x,k*2.1+0.45,z,0.49,0.12,0.83);
  }
  box(scene,"Guide",lamp,sign*2.85,0.006,0,0.017,0.012,15);
  for (let k=0; k<14; k++) box(scene,"Tick",k%4===0?white:steel,sign*3.05,0.012,k*0.55-2,0.15,0.014,0.038);
}

// A single geometry alternates between brushed metal and luminous segments.
// Sorting the existing index stream into arc runs keeps the vertices shared.
const rim = new T.TorusGeometry(2.02,0.045,12,144);
const stream = rim.index!.array;
const sorted = new Uint16Array(stream.length);
for (let u=0; u<144; u++) for (let v=0; v<12; v++) {
  const at = (v*144 + u)*6;
  sorted.set(stream.subarray(at,at+6),(u*12+v)*6);
}
rim.setIndex(new T.BufferAttribute(sorted,1));
for (let i=0; i<12; i++) {
  rim.addGroup(i*864,10*72, i<3 || i>=9 ? 0 : 1);
  rim.addGroup(i*864+10*72,2*72,2);
}
rim.setDrawRange(0, 144*72-72);
const orbital = put(scene,"Segmented ring",rim,[copper,cyan,brass],0,2.45,-0.9);
put(scene,"Steel halo",new T.TorusGeometry(2.14,0.065,16,144),steel,0,2.45,-1.03);
put(scene,"Fine halo",new T.TorusGeometry(1.89,0.009,8,128),white,0,2.45,-0.96);
for (let k=0; k<60; k++) {
  const a = k*pi/30;
  const major = k%5===0;
  const tick = box(scene,"Clock",major?white:brass,2.23*Math.cos(a),2.45+2.23*Math.sin(a),-1.02,
    major?0.16:0.06,0.02,0.026);
  tick.rotation.z=a;
}
const rotor = new T.Group();
rotor.name = "Suspended core";
rotor.position.set(0,2.54,0);
scene.add(rotor);
const form = new T.TorusKnotGeometry(0.95,0.29,320,44,2,3);
const shell = put(rotor,"Interlocked enamel",form,enamel,0,0,0);
shell.scale.set(1.02,1,1.02);
const heart = put(rotor,"Reactor",new T.IcosahedronGeometry(0.36,3),lit(0xffad62,3.8),0,0,0);
const orbit = new T.Group();
// Keep the satellites on a plane in front of the knot and above the base.
orbit.position.set(0,2.55,0.93);
scene.add(orbit);
for (let i=0; i<7; i++) {
  const angle = i*2*pi/7;
  put(orbit,"Satellite",new T.SphereGeometry(i===0?0.137:0.082,24,16),i%2?brass:enamel,
    1.63*Math.cos(angle),1.63*Math.sin(angle),0);
}

function stencil(width:number,height:number,ink:(x:number,y:number)=>boolean) {
  const pixels = new Uint8Array(width*height*4);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const o = ((height-1-y)*width+x)*4;
    pixels[o] = pixels[o+1] = pixels[o+2] = ink(x,y)?255:0;
    pixels[o+3]=255;
  }
  const mask = new T.DataTexture(pixels,width,height);
  mask.magFilter = mask.minFilter = T.LinearFilter;
  mask.needsUpdate = true;
  return mask;
}
const mask = stencil(192,512,(x,y)=>{
  const i = Math.floor(x/24), j = Math.floor(y/16);
  if (i===0 || i===7) return (j%5===0 || j%5===4) && x%24>8 && x%24<16 && y%16>2;
  if ((i+j)%11===0 || j%8===7) return false;
  return Math.abs(x%24-12+(y%16-8)*0.38)<8 && Math.abs(y%16-8)<4.2;
});
for(const sign of [-1,1]){
  const wing = new T.Group();
  wing.position.set(sign*3.22,1.94,-0.35);
  wing.rotation.y = -sign*0.4;
  scene.add(wing);
  const neon = lit(sign<0?mint:peach,1.95);
  neon.alphaMap = mask;
  neon.alphaTest = 0.5;
  neon.side = T.DoubleSide;
  put(wing,"Perforated light",new T.PlaneGeometry(1.08,2.88),neon,0,0,0);
  for(const i of [-1,1]){
    box(wing,"Frame",steel,0,i*1.50,0,1.21,0.05,0.13);
    box(wing,"Frame",steel,i*0.59,0,0,0.05,3,0.13);
    box(wing,"Clamp",brass,i*0.59,-1.51,0,0.12,0.19,0.24);
  }
  box(wing,"Base",black,0,-1.72,0,1.25,0.42,0.51);
}

// The mirrored label must land on the front of the plinth. Its transparent
// background contributes neither shadows nor an extra solid rectangle.
box(scene,"Plinth",alloy(0x142439,0.45,0.28),0,0.355,0,3.48,0.57,1.38);
box(scene,"Cap",steel,0,0.675,0,3.62,0.07,1.43);
box(scene,"Inlay",black,0,0.719,0,3.48,0.018,1.35);
for (const r of [0.49,0.56]) {
  const ring = put(scene,"Levitation coil",new T.TorusGeometry(r,0.013,8,80),copper,0,0.735,0);
  ring.rotation.x=-pi/2;
}
for (const sign of [-1,1]) {
  box(scene,"Inlay strip",sign<0?cyan:copper,sign*1.25,0.731,0.62,0.86,0.008,0.023);
}
box(scene,"Foot",black,0,0.04,0,3.68,0.1,1.5);
const glyphs: Record<string, number[]> = {
  O:[14,17,17,17,17,17,14], R:[30,17,17,30,20,18,17],
  B:[30,17,17,30,17,17,30], I:[31,4,4,4,4,4,31], T:[31,4,4,4,4,4,4],
  "0":[14,17,19,21,25,17,14], "7":[31,1,2,4,8,8,8],
};
const label = stencil(768,108,(x,y)=>{
  const i=Math.floor(x/12),j=Math.floor(y/12);
  const k=Math.floor(i/8);
  const glyph = glyphs["ORBIT 07"[k]];
  return !!glyph && !!((glyph[j-1]??0)&(1<<(5-i%8)));
});
const paint = new T.MeshBasicMaterial({color:new T.Color(0xffd7ad).multiplyScalar(2.35),
  transparent:true,opacity:0.97,depthWrite:false,alphaMap:label,side:T.DoubleSide});
paint.userData.threeRTDecal = {depth:0.015};
put(scene,"Projected lettering",new T.PlaneGeometry(2.35,0.332),paint,0,0.36,0.693);
for (const sign of [-1,1]) for(let i=0;i<3;i++){
  const slot = box(scene,"Vent",i===0?white:brass,sign*(1.3+i*0.12),0.365,0.693,0.04,0.24,0.045);
  slot.rotation.z=-0.29;
}
let frame=0, yaw=0, paused=false, probeFrame=-1;
window.addEventListener("keydown",e=>{
  if(e.code==="Space" && !e.repeat) paused=!paused;
  if(e.code==="ArrowLeft") yaw-=0.08;
  if(e.code==="ArrowRight") yaw+=0.08;
  if(e.code==="KeyC" && !e.repeat) {
    const c = cyan.color.clone();
    cyan.color.copy(copper.color);
    copper.color.copy(c);
    probeFrame=-1;
  }
});
window.addEventListener("resize",()=>{
  renderer.setSize(innerWidth,innerHeight);
  hdr.setSize(innerWidth,innerHeight);
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
});
await renderer.setAnimationLoop(()=>{
  const t=frame/60;
  pulse.value=t;
  const azimuth=yaw+0.085*Math.sin(t*0.4);
  camera.position.set(Math.sin(azimuth)*9.4,2.12,Math.cos(azimuth)*9.4);
  camera.lookAt(0,1.28,0);
  rotor.rotation.set(0.12+0.23*Math.sin(t*0.43),0.37+t*0.31,-0.37+t*0.11);
  orbit.rotation.z=-t*0.55;
  orbital.rotation.z=0.09*Math.sin(t*0.91);
  heart.scale.setScalar(1+0.1*Math.sin(t*2.4));
  if(probeFrame<0 || frame%5===0 && probeFrame!==frame) {
    probeFrame=frame;
    panels.rotation.y=t*0.36;
    studio.update(renderer,lights);
  }
  renderer.setRenderTarget(hdr);
  renderer.render(scene,camera);
  renderer.setRenderTarget(null);
  post.render();
  if(!paused) frame++;
});
