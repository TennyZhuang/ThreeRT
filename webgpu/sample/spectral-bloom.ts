// Spectral Bloom. A self-contained Three.js/WebGPU scene.
// Space pauses, left/right orbit, 1/2/3 select views, 4 tours all three, M toggles material
// extensions, V toggles the local mist. The host owns the tracing switch.
import * as T from "three/webgpu";
import { attribute, cos, float, instanceIndex, mix, positionGeometry,
  sin, smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";

const renderer = new T.WebGPURenderer({ antialias:false });
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.91;
const scene = new T.Scene();
scene.name = "Spectral Bloom";
scene.background = new T.Color(0x050914);
scene.fog = new T.FogExp2(0x131128,0.018);
const camera = new T.PerspectiveCamera(40,innerWidth/innerHeight,0.06,100);
const hdr = new T.RenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType,depthBuffer:true});
hdr.texture.userData.threeRTMainView = true;
const image = texture(hdr.texture);
const glow = bloom(image,0.125,0.42,1.21);
const falloff = uv().sub(0.5).length().pow(2).mul(0.84).oneMinus();
const post = new T.RenderPipeline(renderer,vec4(image.rgb.add(glow.rgb).mul(falloff),1));
const pi = Math.PI, turn = pi*2;
const clock = uniform(0), detail = uniform(1);
let rng = 811;
function random() {
  rng = (1664525*rng+1013904223)>>>0;
  return rng/4294967296;
}

function put(parent:T.Object3D, name:string, geo:T.BufferGeometry, mat:T.Material, x=0,y=0,z=0) {
  const o = new T.Mesh(geo,mat);
  o.name = name;
  o.position.set(x,y,z);
  o.castShadow = o.receiveShadow = !(mat instanceof T.MeshBasicMaterial || mat instanceof T.MeshBasicNodeMaterial);
  parent.add(o);
  return o;
}
function group(parent:T.Object3D,x=0,y=0,z=0) {
  const g = new T.Group();
  g.position.set(x,y,z);
  parent.add(g);
  return g;
}
function lit(color:number,power:number) {
  return new T.MeshBasicMaterial({color:new T.Color(color).multiplyScalar(power)});
}
const metal = (color:number,roughness=0.24,metalness=0.84) => new T.MeshStandardMaterial({color,roughness,metalness});
const box = (p:T.Object3D,m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number) =>
  put(p,"Frame",new T.BoxGeometry(w,h,d),m,x,y,z);
function rim(p:T.Object3D, radius:number, tube:number, m:T.Material, z=0) {
  return put(p,"Inlay",new T.TorusGeometry(radius,tube,8,128),m,0,0,z);
}
function cylinder(p:T.Object3D, m:T.Material, r:number,h:number,y:number) {
  return put(p,"Pedestal",new T.CylinderGeometry(r,r,h,128),m,0,y,0);
}
const ice = lit(0x50deff,2.9), candle = lit(0xff9531,3.2), pearl = lit(0xffe7bf,3.4);
const lacquer = metal(0x17172b,0.19), carbon = metal(0x27263a,0.33);
const gold = new T.MeshPhysicalMaterial({color:0xffba65,metalness:0.91,roughness:0.23,
  clearcoat:0.52,clearcoatRoughness:0.16,anisotropy:0.46});
const bronze = metal(0xbb6c37,0.29);

// Softboxes in a panoramic studio map keep the brushed parts readable in
// the plain WebGPU version. No captured scene or external assets.
const pixels = new Uint8Array(512*256*4);
for(let y=0;y<256;y++) for(let x=0;x<512;x++) {
  const s = x/512, v = y/256;
  const panel = (u:number,t:number,w:number,h:number) =>
    Math.exp(-Math.pow((s-u)/w,8)-Math.pow((v-t)/h,8));
  const cold = panel(0.15,0.32,0.064,0.23)+panel(0.65,0.35,0.033,0.11);
  const hot = panel(0.85,0.33,0.034,0.28)+panel(0.36,0.39,0.075,0.09);
  const white = panel(0.5,0.08,0.42,0.055)*0.95;
  const base = 0.024+0.052*Math.exp(-((v-0.47)**2)*100);
  const k = 4*(x+y*512);
  pixels[k] = Math.min(255,255*(base+hot+cold*0.29+white));
  pixels[k+1] = Math.min(255,255*(base+hot*0.65+cold*0.76+white));
  pixels[k+2] = Math.min(255,255*(base*1.8+hot*0.29+cold+white));
  pixels[k+3] = 255;
}
const studio = new T.DataTexture(pixels,512,256);
studio.magFilter = studio.minFilter = T.LinearFilter;
studio.mapping = T.EquirectangularReflectionMapping;
studio.needsUpdate = true;
scene.environment = studio;
scene.environmentIntensity = 0.62;

const stage = put(scene,"Polished obsidian",new T.PlaneGeometry(58,72),new T.MeshPhysicalMaterial({
  color:0xacb3c8,metalness:0.99,roughness:0.024,clearcoat:0.18,clearcoatRoughness:0.035 }));
stage.rotation.x = -pi/2;
stage.castShadow = false;
const altar = group(scene,0,0,-0.28);
cylinder(altar,lacquer,1.65,0.09,0.045);
cylinder(altar,gold,1.59,0.036,0.106);
cylinder(altar,carbon,1.53,0.1,0.17);
cylinder(altar,candle,1.48,0.018,0.228);
cylinder(altar,lacquer,1.44,0.05,0.26);
for(const r of [0.93,1.12,1.34,1.88,2.95,3.05,6.9,7.02,7.8]) {
  const band = rim(altar,r,r===1.12?0.014:0.009,r===1.12?ice:r<2?gold:bronze);
  band.rotation.x = pi/2;
  band.position.y = r<1.4?0.29:0.006;
}

// A curved, ribbed petal. The same vertex attribute drives the weave,
// edge trim, spectrum and local flex on both sides of the mirror.
function petalGeometry() {
  const w=26, h=54;
  const p:number[]=[], st:number[]=[], vein:number[]=[], ix:number[]=[];
  for(let j=0;j<=h;j++) for(let i=0;i<=w;i++) {
    const u=i/w, v=j/h, a=2*u-1;
    const waist = 0.008+0.482*Math.pow(Math.sin(pi*v),0.72)*(1.12-0.28*v);
    const bend = v*v*(0.85+0.15*Math.cos(a*pi));
    const rib = Math.pow(Math.cos(a*pi*4),2);
    p.push(a*waist+0.27*v*v, 0.23+v*1.96, 0.36*Math.sin(v*pi)-0.26*v*v+
      (0.22*a*a+0.045*rib)*waist+0.086*v*a);
    st.push(u,v);
    vein.push(bend,Math.abs(a));
    if(i<w && j<h) {
      const k=j*(w+1)+i;
      ix.push(k,k+1,k+w+1,k+1,k+w+2,k+w+1);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position",new T.Float32BufferAttribute(p,3));
  g.setAttribute("uv",new T.Float32BufferAttribute(st,2));
  g.setAttribute("vein",new T.Float32BufferAttribute(vein,2));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}
const petal = petalGeometry();
const iris = group(scene,0,2.67,-0.28);
const blade = attribute("vein","vec2");
const high = smoothstep(0.91,0.985,blade.y).add(smoothstep(0.0,0.054,blade.y).oneMinus().mul(0.38));
function enamel(start:T.Color,end:T.Color,phase:number) {
  const m = new T.MeshPhysicalNodeMaterial({side:T.DoubleSide,metalness:0.71,roughness:0.27});
  const tint = uniform(start), tip = uniform(end), shift = uniform(phase);
  const live = clock.mul(1.28).add(shift);
  const wave = sin(live.add(uv().y.mul(5.5)));
  m.positionNode = positionGeometry.add(vec3(0,0,blade.x.mul(wave).mul(0.25)));
  const groove = cos(uv().x.mul(88).add(uv().y.mul(1.5))).mul(0.5).add(0.5);
  const scale = uv().y.mul(0.91).add(wave.mul(0.1)).saturate();
  m.colorNode = mix(mix(tint,tip,scale),vec3(1,0.52,0.16),high);
  m.roughnessNode = float(0.16).add(groove.mul(0.13));
  m.iridescenceNode = detail.mul(0.82);
  m.iridescenceIORNode = float(1.62);
  m.iridescenceThicknessNode = scale.mul(340).add(185).add(groove.mul(22));
  m.clearcoatNode = float(0.45);
  m.clearcoatRoughnessNode = float(0.12);
  m.anisotropyNode = vec2(0.12,0.57).mul(detail);
  const shimmer = smoothstep(0.52,1,wave).mul(0.83).add(0.22);
  m.emissiveNode = vec3(1,0.52,0.16).mul(high.mul(shimmer)).add(tip.mul(groove.mul(0.085)));
  return m;
}
const enamels = [
  enamel(new T.Color(0x31215c),new T.Color(0x00eae8),0),
  enamel(new T.Color(0x053667),new T.Color(0xff4295),1.8),
  enamel(new T.Color(0xae361f),new T.Color(0xffc874),3.3),
];
const rings:T.Group[]=[];
const leaves:{mesh:T.Mesh; ring:number; angle:number}[]=[];
for (let r=0;r<3;r++) {
  const layer = group(iris,0,0,0.26*r);
  rings.push(layer);
  const count = [13,10,8][r];
  for(let i=0;i<count;i++) {
    const a = (i+0.23*r)*turn/count;
    const pivot = group(layer);
    pivot.rotation.z = a;
    const f = put(pivot,"Dichroic petal",petal,enamels[r]);
    f.scale.set(1.0-0.095*r,1.0-0.187*r,1.0);
    leaves.push({mesh:f,ring:r,angle:a});
  }
}
const core = group(iris,0,0,0.94);
for (const [radius,width] of [[0.54,0.046],[0.62,0.012],[0.68,0.016]]) rim(core,radius,width,gold);
rim(core,0.58,0.017,pearl);
const gem = new T.MeshPhysicalMaterial({color:0x2dd1ee,roughness:0.085,transmission:0.84,thickness:0.8,
  ior:1.52,clearcoat:0.57,clearcoatRoughness:0.08,attenuationDistance:1.1,
  attenuationColor:0x82ffff,dispersion:1.4,flatShading:true});
const crystal = put(core,"Optical crown",new T.IcosahedronGeometry(0.53,1),gem,0,0,0.04);
put(core,"Incandescent seed",new T.IcosahedronGeometry(0.135,2),lit(0x18ffd5,1.8),0,0,-0.07);
const prong = new T.OctahedronGeometry(0.065);
for(let j=0;j<24;j++) {
  const a = j*turn/24;
  const pin = put(core,"Filigree",prong,j%3===0 ? pearl:gold,Math.sin(a)*0.615,Math.cos(a)*0.615,0.045);
  pin.rotation.z = -a;
  pin.scale.set(0.55,1.8,1);
}

// Gilded flutes and silk curtains catch both grazing highlights and shadow.
const velvet = new T.MeshPhysicalMaterial({ color:0x411126,roughness:0.94,side:T.DoubleSide,
  sheen:1,sheenColor:0xff5272,sheenRoughness:0.57,diffuseRoughness:0.48 });
const silk = new T.PlaneGeometry(6.5,12,224,20);
const cloth = silk.getAttribute("position");
for(let i=0;i<cloth.count;i++) {
  const x=cloth.getX(i),y=cloth.getY(i),u=x*9+y*0.08+Math.sin(y*0.46)*0.4;
  cloth.setZ(i,0.19*Math.cos(u)+0.085*Math.sin(2*u)+0.038*Math.cos(u*0.52));
}
silk.computeVertexNormals();
box(scene,lacquer,0,4,-8,28,12,0.36);
for(const side of [-1,1]) {
  put(scene,"Velvet",silk,velvet,side*7.55,5,-6.55).rotation.y = -side*0.27;
  for(let j=0;j<12;j++) {
    const offset=side*(2.82+0.235*j);
    const height=7.25-j*0.25;
    const rod=put(scene,"Pipes",new T.CylinderGeometry(0.088,0.088,height,12),j%3?bronze:gold,
      offset,height/2,-6.4+0.09*j);
    rod.castShadow=false;
    box(scene,j%3 ? candle:pearl,offset,height-0.11,-6.31+0.09*j,0.088,0.05,0.018);
  }
}
const arch = group(scene,0,2.9,-4.9);
for (const r of [3.17,3.24,3.42,3.5,4.32,4.45]) rim(arch,r,r===3.24?0.033:0.014,
  r===3.24 || r===4.32 ? candle:gold);
const ticks = new T.InstancedMesh(new T.BoxGeometry(0.023,1,0.024),gold,144);
ticks.name = "Guilloche";
const temp = new T.Object3D();
for(let j=0;j<ticks.count;j++) {
  const a=j*turn/ticks.count;
  temp.position.set(3.89*Math.sin(a),3.89*Math.cos(a),0);
  temp.rotation.z=-a; temp.scale.y=j%6 ? 0.28 : 0.69;
  temp.updateMatrix();
  ticks.setMatrixAt(j,temp.matrix);
}
arch.add(ticks);

const mist = group(scene);
const lamps:T.Group[] = [];
for (const side of [-1,1]) {
  for(let j=0;j<4;j++) {
    const z = 3.5-2.62*j;
    const x = side*(5.5-0.55*j);
    const tower = group(scene,x,0,z);
    lamps.push(tower);
    cylinder(tower,lacquer,0.39,0.15,0.075);
    cylinder(tower,gold,0.32,0.045,0.17);
    const height = 0.97+0.54*j;
    cylinder(tower,carbon,0.23,height,0.19+height/2);
    cylinder(tower,gold,0.27,0.07,height+0.2);
    const bulb = put(tower,"Luminous cabochon",new T.OctahedronGeometry(0.192,1),j%2 ? ice : candle,
      0,height+0.56,0);
    bulb.scale.y=1.87;
    for(const a of [0,pi/2]) {
      const cage = rim(tower,0.27,0.014,gold);
      cage.position.y=height+0.56;
      cage.rotation.y=a;
      cage.scale.y=1.76;
    }
    box(tower, j%2?ice:candle, 0, height*0.5+0.19,0.228,0.032,height*0.88,0.024);
    box(scene,lacquer,side*7.7,4,z,0.65,8,0.58);
    box(scene,bronze,side*7.32,4,z,0.18,8,0.65);
    box(scene,ice,side*7.19,4,z,0.043,7.88,0.064);
  }
  for(let j=0;j<2;j++) {
    const field = group(mist,side*(2.85+j*2.1),2.37,-2.9+j*2.2);
    field.scale.set(0.72,4.65,0.68);
    field.rotation.z=-side*(0.38+j*0.18);
    field.userData.threeRTVolume = {shape:"sphere",density:0.068,
      color:j?0x2de3ff:0xff8f28,intensity:0.47};
  }
}

// The iris screen is real procedural coverage. Rays through the slits
// continue to the backdrop, even outside the main view.
const screen = new T.MeshBasicNodeMaterial({side:T.DoubleSide});
const band = uv().x.mul(52).add(sin(uv().y.mul(6)).mul(0.7)).add(clock.mul(0.3));
screen.colorNode = vec3(0.53,0.19,0.048).mul(uv().y.mul(0.72).add(0.15));
screen.maskNode = cos(band.mul(turn)).greaterThan(0.91);
put(scene,"Perforated canopy",new T.PlaneGeometry(6.4,9),screen,0,4,-7.66);
const sparks = new T.MeshBasicNodeMaterial();
const seed = attribute("seed","vec2");
const power = sin(clock.mul(1.64).add(seed.y.mul(9)).add(float(instanceIndex).mul(2.31))).mul(0.46).add(0.54);
sparks.colorNode = mix(vec3(0.075,0.76,1),vec3(1,0.41,0.055),seed.x).mul(power.pow(2).mul(5.0));
const bits = new T.OctahedronGeometry(1);
const dust = new T.InstancedMesh(bits,sparks,216);
dust.name = "Phosphor";
const seeds = new Float32Array(2*dust.count);
for(let i=0;i<dust.count;i++) {
  const dir = random()*turn;
  const radius = 2.26+Math.pow(random(),1.4)*3.42;
  seeds[2*i] = random();
  seeds[2*i+1] = random();
  temp.position.set(Math.cos(dir)*radius,Math.sin(dir)*radius*0.58,random()*4-2);
  temp.rotation.set(random(),random(),random()*pi);
  temp.scale.setScalar(0.009+Math.pow(random(),3)*0.028);
  temp.scale.y*=1.8;
  temp.updateMatrix();
  dust.setMatrixAt(i,temp.matrix);
}
bits.setAttribute("seed",new T.InstancedBufferAttribute(seeds,2));
dust.position.set(0,2.82,-1.18);
scene.add(dust);
scene.add(new T.HemisphereLight(0xb2deff,0x6f2752,0.75));
const key = new T.DirectionalLight(0xffe7bc,1.95);
key.position.set(-3.1,6,4.9); key.castShadow=true;
const cool = new T.PointLight(0x229dff,43,14);
cool.position.set(3.35,3.34,1.45); cool.castShadow=true;
const warm = new T.PointLight(0xff5126,32,12);
warm.position.set(-2.85,1.65,1.6); warm.castShadow=true;
scene.add(key,cool,warm);

let paused=false, frame=0, view=1, yaw=0;
window.addEventListener("keydown",e=>{
  if(e.code==="Space") paused=!paused;
  if(e.code==="ArrowLeft") yaw-=0.14;
  if(e.code==="ArrowRight") yaw+=0.14;
  if(e.code==="KeyV") mist.visible=!mist.visible;
  if(e.code==="KeyM") {
    detail.value = 1-detail.value;
    velvet.sheen=detail.value;
    gem.dispersion=detail.value*1.4;
    gold.anisotropy=detail.value*0.46;
  }
  if(["Digit1","Digit2","Digit3","Digit4"].includes(e.code)) view=Number(e.code.slice(-1));
});
window.addEventListener("resize",()=>{
  renderer.setSize(innerWidth,innerHeight);
  hdr.setSize(innerWidth,innerHeight);
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
});
await renderer.setAnimationLoop(()=>{
  const t=frame/60;
  clock.value=t;
  const shot = view===4 ? [1,2,3,1][Math.floor(t/3)%4] : view;
  const angle=yaw+0.31*Math.sin(0.55*t-0.55);
  const range=shot===1 ? 11.12+0.38*Math.cos(t*0.88) : shot===2 ? 4.9+0.46*Math.cos(t*0.92) : 8.84;
  const eye=shot===3 ? 1.6+0.36*Math.cos(t) : 1.82+0.6*Math.sin(0.76*t);
  camera.position.set(range*Math.sin(angle),eye,range*Math.cos(angle));
  camera.lookAt(0,shot===1 ? 1.29 : shot===2 ? 2.66 : -2.87,0);
  iris.position.y=2.66+0.075*Math.sin(t*1.42);
  iris.rotation.y=0.11*Math.sin(t*0.87);
  core.rotation.z=t*0.49;
  crystal.rotation.set(t*0.42,t*0.58,0);
  rings[0].rotation.z=0.12*t;
  rings[1].rotation.z=-0.17*t;
  rings[2].rotation.z=0.26*t;
  for(const {mesh,ring,angle} of leaves) {
    const swell = Math.sin(1.73*t+angle*2+ring*0.79);
    mesh.rotation.set(0.053+ring*0.055+0.2*swell,0.32+ring*0.16+0.23*Math.sin(t+angle),0);
  }
  dust.rotation.set(0.09*Math.sin(t*0.7),0.19*Math.sin(t*0.53),0.082*Math.sin(t));
  arch.rotation.z=0.018*t;
  for(let k=0;k<lamps.length;k++) lamps[k].rotation.y=0.37*Math.sin(t+k);
  warm.position.x=-3.0+0.76*Math.sin(t*1.15);
  cool.position.y=3.85+1.32*Math.cos(t*0.92);
  renderer.setRenderTarget(hdr);
  renderer.render(scene,camera);
  renderer.setRenderTarget(null);
  post.render();
  if(!paused) frame++;
});
