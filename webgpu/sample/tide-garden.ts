// Tide Garden. A self-contained Three.js scene, with no engine imports.
// A/D move, space jumps, arrows orbit, P pauses, F toggles reflected
// embers, W stops the wind, G hides the glass.
import * as T from "three/webgpu";
import { cos, mix, positionGeometry, sin, texture, uniform, uv, vec3, vec4 } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const renderer = new T.WebGPURenderer({ antialias: false });
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;
const scene = new T.Scene();
scene.name = "Tide Garden";
scene.background = new T.Color(0x17254c);
scene.fog = new T.FogExp2(0x142d57,0.026);
const camera = new T.PerspectiveCamera(40,innerWidth/innerHeight,0.05,85);
const hdr = new T.RenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType});
hdr.texture.userData.threeRTMainView = true;
const frame = texture(hdr.texture);
const glow = bloom(frame,0.225,0.45,1.02);
const vignette = uv().sub(0.5).length().pow(2).mul(0.68).oneMinus();
const finish = new T.RenderPipeline(renderer,vec4(frame.rgb.add(glow.rgb).mul(vignette),1));
const pi = Math.PI, tau = pi*2;
const clock = uniform(0), wind = uniform(1);
let seed = 8635;
const random = () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const span = (a:number,b:number) => a+(b-a)*random();
const v = (x:number,y:number,z:number) => new T.Vector3(x,y,z);
const tint = (color:number,k=1) => new T.Color(color).multiplyScalar(k);
const lamp = (color:number,k=1) => new T.MeshBasicMaterial({color:tint(color,k),fog:false});
const paint = (color:number,roughness=0.68,metalness=0.05) =>
  new T.MeshStandardMaterial({color,roughness,metalness});
const stone = paint(0x1b2c3f,0.38,0.34), ink = paint(0x121524,0.34,0.43);
const gold = paint(0xffb94a,0.22,0.72), lacquer = paint(0xd43218,0.32,0.18);
const warm = lamp(0xff6722,3.9), pearl = lamp(0xffdf99,3.4), ice = lamp(0x45f7ea,2.2);
const box = new T.BoxGeometry(), ball = new T.SphereGeometry(1,28,16);
const column = new T.CylinderGeometry(1,1,1,24);
function group(parent: T.Object3D,name:string,x:number,y:number,z:number) {
  const o = new T.Group();
  o.name = name;
  o.position.set(x,y,z);
  parent.add(o);
  return o;
}
function shape(parent:T.Object3D,name:string,g:T.BufferGeometry,m:T.Material,x:number,y:number,z:number,
    w=1,h=1,d=1) {
  const o = new T.Mesh(g,m);
  o.name = name;
  o.position.set(x,y,z);
  o.scale.set(w,h,d);
  o.castShadow = o.receiveShadow = !(m instanceof T.MeshBasicMaterial);
  parent.add(o);
  return o;
}
function beam(parent:T.Object3D,name:string,m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number) {
  return shape(parent,name,box,m,x,y,z,w,h,d);
}
function oval(parent:T.Object3D,name:string,m:T.Material,x:number,y:number,z:number,w:number,h=w,d=w) {
  return shape(parent,name,ball,m,x,y,z,w,h,d);
}
function hoop(parent:T.Object3D,name:string,m:T.Material,x:number,y:number,z:number,r:number,t:number) {
  return shape(parent,name,new T.TorusGeometry(r,t,8,80),m,x,y,z);
}
function line(parent:T.Object3D,name:string,m:T.Material,points:T.Vector3[],radius:number) {
  return shape(parent,name,new T.TubeGeometry(new T.CatmullRomCurve3(points),20,radius,7),m,0,0,0);
}
function merge(parent:T.Object3D,name:string,geometries:T.BufferGeometry[],material:T.Material) {
  const g = mergeGeometries(geometries);
  for (const a of geometries) a.dispose();
  return shape(parent,name,g,material,0,0,0);
}

// Layered silhouettes behind the gate. Real geometry lets offscreen ridges
// and the luminous moon appear in the water without a planar mirror pass.
const sky = new T.MeshBasicNodeMaterial({fog:false});
sky.colorNode = mix(vec3(0.055,0.39,0.51),vec3(0.008,0.011,0.07),uv().y.sub(0.51).mul(4.6).saturate().pow(0.79));
shape(scene,"Sea mist",new T.PlaneGeometry(98,52),sky,0,0,-28).castShadow = false;
const moon = group(scene,"Winter moon",-4.45,4.71,-12.5);
moon.scale.setScalar(0.79);
const disk = lamp(0xffdfac,1.37);
shape(moon,"Porcelain",new T.CircleGeometry(2.76,96),disk,0,0,0);
hoop(moon,"Lunar halo",lamp(0xffce86,1.7),0,0,0,3.02,0.014);
hoop(moon,"Lunar halo",lamp(0xffce86,1.1),0,0,0,3.14,0.005);
for (let i=0;i<4;i++) {
  const ridge = new T.Shape();
  ridge.moveTo(-34,-4);
  const n = i+1;
  for (let k=0;k<=300;k++) {
    const x = k*68/300-34;
    const far = Math.min(1,Math.abs(x+3)/10);
    const h = Math.sin(x*0.53+n*2)+0.41*Math.cos(x*1.7+n)+0.16*Math.cos(x*4.2+n*3);
    ridge.lineTo(x,0.38+(3-i)*0.53+far*1.05+h*(1.05-i*0.18)*(.43+.65*far)+span(-0.13,0.13));
  }
  ridge.lineTo(34,-4);
  const m = lamp([0x3c758e,0x2e547d,0x1c3259,0x101933][i]);
  shape(scene,"Mountain "+i,new T.ShapeGeometry(ridge),m,0,0,-11.8+i*1.95);
}
const trails:T.BufferGeometry[] = [];
for(let i=0;i<28;i++){
  const size = span(0.45,2.4);
  trails.push(new T.SphereGeometry(1,12,4).scale(size,span(0.006,0.025),0.02)
    .translate(span(-13,12),span(1.5,4.6),-10));
}
merge(scene,"Wisps",trails,lamp(0x92b5dc,0.59));
const stars:T.BufferGeometry[]=[];
for(let i=0;i<370;i++){
  const r=span(0.006,0.033);
  stars.push(new T.PlaneGeometry(r,r).translate(span(-19,19),span(4.5,11),-20));
}
merge(scene,"Stars",stars,lamp(0xfff6e0,2));

// A tessellated surface and flat geometric normals give both the ray origins
// and the reflected image the same ripples as the visible water.
const water = new T.MeshStandardNodeMaterial({
  color:0x9cdfed,metalness:0.93,roughness:0.043,flatShading:true,
});
const p = positionGeometry;
const wave = sin(p.y.mul(5.5).add(p.x.mul(0.8)).sub(clock.mul(1.8))).mul(0.008)
  .add(sin(p.y.mul(11.2).sub(p.x.mul(2.3)).add(clock.mul(2.4))).mul(0.003))
  .add(cos(p.x.mul(1.6).sub(clock).add(p.y)).mul(0.005));
water.positionNode = p.add(vec3(0,0,wave.mul(wind).mul(0.39)));
const pond = shape(scene,"Tidal mirror",new T.PlaneGeometry(28,21,162,196),water,0,0,-0.5);
pond.rotation.x = -pi/2;
pond.castShadow = false;

// A lacquered gate and its brass joints. The hanging panes are ordinary
// transparent materials. Their overlap is visible from both sides.
const gate = group(scene,"Gate of bells",-1.5,0,-3);
const glass:T.Mesh[]=[];
for (const side of [-1,1]) {
  const x=2.36*side;
  const post=group(gate,"Pillar",x,0,0);
  post.rotation.z=side*0.055;
  shape(post,"Post",column,lacquer,0,1.85,0,0.17,3.72,0.17);
  shape(post,"Foot",column,ink,0,0.41,0,0.21,0.82,0.21);
  for(const [y,h] of [[0.19,0.04],[0.78,0.065],[0.88,0.018],[2.65,0.066],[3.43,0.14]]) {
    shape(post,"Collar",column,gold,0,y,0,0.208,h,0.208);
  }
  shape(post,"Cap",column,ink,0,3.54,0,0.32,0.105,0.32);
  beam(post,"Footing",stone,0,0.09,0,0.83,0.3,0.79);
  const frame=group(gate,"Wind chime",side*1.74,2.75,0.02);
  const ring=hoop(frame,"Loop",gold,0,-0.28,0,0.13,0.022);
  ring.rotation.y=0.2;
  line(frame,"Chain",gold,[v(0,0,0),v(0,-0.12,0),v(0,-0.16,0)],0.012);
  for(let k=0;k<2;k++){
    const m=new T.MeshBasicMaterial({color:tint(k===0?0x00d6ff:0xff1a3c,1.1),transparent:true,
      opacity:0.55,side:T.DoubleSide,depthWrite:false});
    const panel=shape(frame,"Stained glass",new T.PlaneGeometry(0.42,1.14-k*0.22),m,k===0?-0.075:0.075,-0.94,0.03-k*0.11);
    panel.castShadow=true;
    glass.push(panel);
  }
  const knot=beam(frame,"Jewel",warm,0,-0.88,0.08,0.13,0.13,0.055);
  knot.rotation.z=pi/4;
  beam(frame,"Pendant",gold,0,-1.51,0,0.43,0.038,0.14);
  for(const n of [-1,0,1]) beam(frame,"Tassel",warm,n*0.115,-1.68,0,0.018,0.28,0.025);
}
beam(gate,"Lower tie",lacquer,0,2.91,0,5.87,0.24,0.27);
beam(gate,"Gold piping",gold,0,2.8,0,5.9,0.042,0.29);
beam(gate,"Upper tie",lacquer,0,3.69,0,6.4,0.28,0.49);
beam(gate,"Seal",ink,0,3.27,0.05,0.49,0.91,0.39);
beam(gate,"Hanging plaque",gold,0,3.24,0.27,0.42,0.88,0.05);
beam(gate,"Signet",ink,0,3.24,0.301,0.37,0.8,0.02);
beam(gate,"Crest",warm,0,3.22,0.325,0.18,0.18,0.03).rotation.z=pi/4;
for (const y of [2.96,3.52]) beam(gate,"Inscription",pearl,0,y,0.322,0.068,0.062,0.02);
const eave = new T.Shape();
eave.moveTo(-3.68,4.13);
eave.quadraticCurveTo(0,3.54,3.68,4.13);
eave.lineTo(3.48,3.8);
eave.quadraticCurveTo(0,3.41,-3.48,3.8);
eave.closePath();
shape(gate,"Swept eaves",new T.ExtrudeGeometry(eave,{depth:0.62,bevelSize:0.03,bevelThickness:0.02}),ink,0,0,-0.31);
line(gate,"Roof light",warm,[v(-3.61,4.08,0.35),v(-1.82,3.86,0.35),v(0,3.79,0.35),v(1.82,3.86,0.35),v(3.61,4.08,0.35)],0.014);
for(const x of [-3.22,3.22]) {
  beam(gate,"Edge",gold,x,3.78,0,0.17,0.3,0.61);
  oval(gate,"Bell",warm,x,3.24,0,0.12,0.19,0.12);
  beam(gate,"String",ink,x,3.5,0,0.012,0.33,0.012);
}

// Garden lanterns and stepping stones.
const paper=lamp(0xff7922,3.25);
function lantern(x:number,z:number,s:number,y=0) {
  const pillar = group(scene,"Water lantern",x,y,z);
  pillar.scale.setScalar(s);
  beam(pillar,"Plinth",stone,0,0.11,0,0.58,0.3,0.58);
  beam(pillar,"Rim",gold,0,0.28,0,0.52,0.045,0.52);
  beam(pillar,"Paper",paper,0,0.59,0,0.394,0.57,0.394);
  for (const offset of [-0.22,0.22]) beam(pillar,"Lattice",ink,0,0.59+offset,0,0.415,0.019,0.414);
  const emblem = beam(pillar,"Seal",lacquer,0,0.59,0.207,0.108,0.108,0.019);
  emblem.rotation.z=pi/4;
  for(const side of [-1,1]) for(const end of [-1,1]) {
    beam(pillar,"Rail",ink,side*0.204,0.57,end*0.204,0.043,0.63,0.043);
  }
  beam(pillar,"Cap",ink,0,0.92,0,0.66,0.12,0.66);
  shape(pillar,"Crown",new T.CylinderGeometry(0.06,0.47,0.22,4),stone,0,1.08,0).rotation.y=pi/4;
  oval(pillar,"Finial",gold,0,1.23,0,0.062,0.075,0.062);
  pillar.rotation.y=x*0.27;
}
for(const [x,z,s] of [[-4.16,1.78,1.22],[-3.06,-1.22,0.56],[0.5,-1.6,0.54],[4.2,1.6,0.9],
    [-5.95,-2.26,0.65],[5.6,-2.3,0.53],[-1.77,-4.6,0.42],[-0.82,-4.32,0.42]]) lantern(x,z,s);
const walk = new T.CylinderGeometry(1,0.95,1,9,1);
function rock(x:number,z:number,w:number,d:number,h:number) {
  const o=shape(scene,"Basalt",walk,stone,x,h*0.18,z,w,h,d);
  o.rotation.y=span(0,pi);
  return o;
}
const platform=rock(1.52,0.65,1.65,1.16,0.44);
platform.rotation.y=0.05;
for(let i=0;i<9;i++) {
  const f=i/8;
  rock(0.45-2.7*f+0.22*Math.sin(i*1.5),0.5-5.2*f,0.58-0.24*f,0.36,span(0.16,0.28));
}
for(let i=0;i<32;i++) {
  const side=i%2===0?1:-1;
  rock(side*span(3.45,8.6),span(-5,1.8),span(0.26,1.25),span(0.35,1.2),span(0.28,0.94));
}
for(let i=0;i<7;i++) {
  const o=rock(span(2.5,3.6),span(0.5,1.6),span(0.12,0.53),0.28,span(0.09,0.32));
  o.rotation.x = span(-0.15,0.15);
}

// Irregular, tapered limbs. Each crown is built out of hundreds of
// individual leaf facets, batched by pigment.
const bark = paint(0x3e2030,0.86);
const buds:T.Vector3[]=[];
function branch(a:T.Vector3,b:T.Vector3,r:number,depth:number) {
  const dir=b.clone().sub(a);
  const mid=b.clone().lerp(a,0.5);
  const trunk=shape(scene,"Plum",new T.CylinderGeometry(r*0.68,r,dir.length()+r*0.24,7),bark,mid.x,mid.y,mid.z);
  trunk.quaternion.setFromUnitVectors(v(0,1,0),dir.normalize());
  if(depth<=1) buds.push(b);
  if(depth===0) return;
  for(let i=0;i<3;i++) {
    const limb=b.clone().add(v(span(-1,1)*depth*0.44,span(0.23,0.56)*depth*0.76,span(-0.66,0.66)));
    branch(b,limb,r*0.54,depth-1);
  }
}
branch(v(5.3,0,-0.6),v(4.41,1.65,-0.83),0.35,3);
branch(v(4.8,0.87,-0.7),v(3.44,2.61,-1.54),0.19,2);
branch(v(-6.2,-0.1,0.45),v(-5.3,2.04,-0.44),0.28,3);
const foliage=[paint(0x6e1846),paint(0xd72f56),paint(0xf58191),lamp(0xffac9c,1.16)];
const petals=foliage.map(()=>[] as T.BufferGeometry[]);
for (const pos of buds) {
  for(let j=0;j<72;j++){
    const r=span(0,0.86),a=random()*tau;
    const h=span(-0.21,0.28)*(1-r);
    const scale=span(0.043,0.172);
    const index = h<0?random()<0.7?0:1:random()<0.06?3:random()<0.6?2:1;
    petals[index].push(new T.OctahedronGeometry(1)
      .scale(scale,scale*0.58,scale*0.85).rotateZ(a).rotateY(a*2).translate(
        pos.x+Math.cos(a)*r,pos.y+h,pos.z+Math.sin(a)*r));
  }
}
for(const [i,m] of foliage.entries()) merge(scene,"Plum blossom",petals[i],m);

// Wind-driven grass. Base positions and per-vertex height stay constant;
// the only per-frame inputs are the two scalar uniforms.
const blades:T.BufferGeometry[]=[];
for(let i=0;i<610;i++){
  const x=(i%2?1:-1)*span(3.18,6.6),z=span(-2.7,3.44);
  const blade = new T.PlaneGeometry(span(0.022,0.07),1,1,5);
  const pos=blade.getAttribute("position");
  const h=span(0.24,1.24);
  for(let k=0;k<pos.count;k++) {
    const q=pos.getY(k)+0.5;
    pos.setXYZ(k,pos.getX(k)*(1-q*0.95)+q*q*0.21,q*h,0);
  }
  blades.push(blade.rotateY(span(0,tau)).translate(x,0,z));
}
const reeds = new T.MeshStandardNodeMaterial({color:0x41c39e,side:T.DoubleSide,roughness:0.7});
const gust = sin(p.x.mul(1.7).add(p.z).add(clock.mul(2.1))).mul(wind).mul(p.y.pow(2));
reeds.positionNode = p.add(vec3(gust.mul(0.31),0,gust.mul(0.08)));
merge(scene,"Wind in reeds",blades,reeds);

// A little courier, ceramic shell, lacquer joints and flickering face.
const hare = group(scene,"Courier",1.4,0.3,0.76);
const shell = paint(0xfff2cc,0.24,0.18), pad=paint(0x38283a,0.49);
const face = paint(0x101733,0.14,0.55);
const coral = paint(0xf33523,0.43,0.11);
const hood = group(hare,"Head",0,1.24,0);
const ears:T.Mesh[]=[], feet:T.Group[]=[], eyes:T.Mesh[]=[];
shape(hood,"Casing",new RoundedBoxGeometry(1.09,0.86,0.86,4,0.34),shell,0,0,0);
oval(hood,"Visor seal",gold,0,-0.025,0.338,0.492,0.38,0.196);
oval(hood,"Visor",face,0,-0.025,0.37,0.47,0.356,0.194);
for(const s of [-1,1]){
  const ear=oval(hood,"Ear",shell,0.27*s,0.565,0,0.135,0.459,0.129);
  ear.rotation.z=-s*0.2;
  ears.push(ear);
  oval(ear,"Inlay",coral,0,0.18,0.63,0.59,0.68,0.32);
  oval(hood,"Hinge",gold,s*0.52,-0.052,0,0.094,0.184,0.171);
  const eye=oval(hood,"Signal",ice,s*0.186,0.015,0.549,0.042,0.103,0.025);
  eyes.push(eye);
  for(let i=0;i<3;i++) {
    const x=s*(0.211+i*0.04);
    oval(hood,"Freckle",warm,x,-0.11,0.528-(i+1)*0.014,0.014,0.013,0.014);
  }
  const leg=group(hare,"Boot",s*0.188,0.405,0);
  oval(leg,"Ankle",pad,0,-0.128,0,0.113,0.21,0.117);
  oval(leg,"Foot",shell,0,-0.265,0.064,0.178,0.131,0.245);
  oval(leg,"Sole",ink,0,-0.353,0.072,0.178,0.055,0.224);
  feet.push(leg);
}
oval(hare,"Body",shell,0,0.59,0,0.363,0.428,0.315);
shape(hare,"Pack",new RoundedBoxGeometry(0.57,0.58,0.33,3,0.088),coral,0,0.646,-0.311);
oval(hare,"Button",gold,0,0.582,0.318,0.096,0.094,0.032);
oval(hare,"Compass",ice,0,0.582,0.341,0.06,0.06,0.016);
oval(hare,"Scarf",coral,0,0.863,0,0.446,0.137,0.418);
const cloth = new T.MeshStandardNodeMaterial({color:0xff3511,side:T.DoubleSide});
const bend = sin(p.x.mul(5.8).sub(clock.mul(4.3))).mul(p.x).mul(wind);
cloth.positionNode=p.add(vec3(0,bend.mul(0.099),bend.mul(0.16)));
const ribbon = shape(hare,"Silk ribbon",new T.PlaneGeometry(1.04,0.16,24,3).translate(0.52,0,0),
  cloth,0.27,0.844,-0.22);
ribbon.rotation.set(0.04,0.3,-0.24);
const hand = oval(hare,"Sleeve",shell,0.38,0.62,0,0.135,0.257,0.158);
hand.rotation.z=0.4;
oval(hare,"Glove",pad,0.47,0.446,0.061,0.123,0.115,0.126);
oval(hare,"Sleeve",shell,-0.385,0.69,0.132,0.239,0.134,0.14).rotation.z=-0.16;
oval(hare,"Glove",pad,-0.6,0.726,0.181,0.126,0.119,0.123);
const light = group(hare,"Guide light",-0.62,0.77,0.162);
beam(light,"Staff",gold,0,0.28,0,0.027,0.91,0.027);
beam(light,"Hook",gold,-0.154,0.72,0,0.334,0.035,0.03);
const flame = group(light,"Beacon",-0.28,0.74,0);
line(flame,"Loop",gold,[v(0,0,0),v(0,-0.04,0),v(0,-0.11,0)],0.018);
oval(flame,"Heart",pearl,0,-0.3,0,0.139,0.2,0.14);
for(let i=0;i<6;i++) {
  const t=(i-2.5)*0.059;
  shape(flame,"Rib",column,warm,0,-0.3+t,0,0.153*Math.sqrt(1-(t/0.22)**2),0.026,0.153*Math.sqrt(1-(t/0.22)**2));
}
for(let i=0;i<2;i++) shape(flame,"Disc",column,ink,0,-0.104-i*0.394,0,0.101,0.051,0.101);
oval(flame,"Drop",warm,0,-0.615,0,0.018,0.086,0.018);

// Falling petals keep one BLAS. They cross the waterline and the character
// so the same shot also exercises rigid instances and vertex deformation.
const fall = new T.InstancedMesh(new T.OctahedronGeometry(1),lamp(0xff729c,1.38),44);
fall.name="Petal drift";
fall.frustumCulled=false;
scene.add(fall);
const drift = new T.Object3D();

// Only world-space embers, smoke and pollen opt into secondary rays. Bloom
// stays in the camera's post chain and cannot become a shadow caster.
function radial(smoke:boolean) {
  const n=96, data=new Uint8Array(n*n*4);
  for(let y=0;y<n;y++) for(let x=0;x<n;x++){
    const u=2*(x+0.5)/n-1,v=2*(y+0.5)/n-1;
    const d=Math.sqrt(u*u+v*v);
    const f=smoke?(0.72+0.18*Math.sin(7*u+4*v)+0.14*Math.cos(13*v-6*u)):
      (0.85*Math.exp(-d*d*15)+0.2);
    const j=(x+y*n)*4;
    data[j]=data[j+1]=data[j+2]=255;
    data[j+3]=Math.min(255,255*f*Math.max(0,1-d)**1.4);
  }
  const t = new T.DataTexture(data,n,n);
  t.magFilter=t.minFilter=T.LinearFilter;
  t.needsUpdate=true;
  return t;
}
const mist = new T.SpriteMaterial({color:0xffd2ae,map:radial(true),transparent:true,depthWrite:false,opacity:0.147});
const spark = new T.SpriteMaterial({color:tint(0xff9239,6),map:radial(false),blending:T.AdditiveBlending,depthWrite:false});
spark.userData.threeRTEffect = true;
mist.userData.threeRTEffect = true;
const haze:T.Sprite[]=[], motes:T.Sprite[]=[];
for(let i=0;i<11;i++) {
  const puff=new T.Sprite(mist);
  puff.name="Incense";
  haze.push(puff);
  scene.add(puff);
}
for(let i=0;i<57;i++) {
  const ember=new T.Sprite(spark);
  ember.name="Ember";
  ember.scale.setScalar(span(0.042,0.149));
  motes.push(ember);
  scene.add(ember);
}
const sparks=new T.BufferGeometry();
const spots:number[]=[];
for(let i=0;i<75;i++) spots.push(span(-6.8,6.8),span(0.1,3.3),span(-2.8,3));
sparks.setAttribute("position",new T.Float32BufferAttribute(spots,3));
const dust=new T.Points(sparks,new T.PointsMaterial({color:tint(0x8bfcff,2.6),size:1,
  blending:T.AdditiveBlending,transparent:true,depthWrite:false}));
dust.name="Pollen";
dust.userData.threeRTEffect = true;
scene.add(dust);

const key=new T.DirectionalLight(0xffdeb3,2.08);
key.position.set(-3.8,7.6,3.1);
key.castShadow=true;
const rim=new T.DirectionalLight(0x4fedff,2.58);
rim.position.set(2,3,-5);
rim.castShadow=true;
const heart=new T.PointLight(0xff7921,3.2,3.35,2);
heart.castShadow=true;
const lanternGlow=new T.PointLight(0xff682c,9,4.9,2);
lanternGlow.position.set(-3.85,0.95,1.5);
scene.add(key,rim,heart,lanternGlow,new T.HemisphereLight(0xb8c7ff,0x4258be,0.91));

let tick=0, yaw=0, paused=false, jump=-10, position=1.43, manual=false;
const keys=new Set<string>();
window.addEventListener("keydown",e=>{
  keys.add(e.code);
  if (["KeyA","KeyD","Space"].includes(e.code)) manual=true;
  if(e.repeat) return;
  if(e.code==="Space" && tick/60-jump>0.8) jump=tick/60;
  if(e.code==="KeyP") paused=!paused;
  if(e.code==="KeyW") wind.value=1-wind.value;
  if(e.code==="KeyG") for (const pane of glass) pane.visible=!pane.visible;
  if(e.code==="KeyF"){
    const on=!spark.userData.threeRTEffect;
    spark.userData.threeRTEffect=mist.userData.threeRTEffect=dust.userData.threeRTEffect=on;
  }
});
window.addEventListener("keyup",e=>keys.delete(e.code));
window.addEventListener("resize",()=>{
  renderer.setSize(innerWidth,innerHeight);
  hdr.setSize(innerWidth,innerHeight);
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
});
await renderer.setAnimationLoop(()=>{
  const t=clock.value=tick/60;
  const direction=Number(keys.has("KeyD"))-Number(keys.has("KeyA"));
  yaw=T.MathUtils.clamp(yaw+0.01*(Number(keys.has("ArrowRight"))-Number(keys.has("ArrowLeft"))),-0.5,0.5);
  if(!paused) position=T.MathUtils.clamp(position+0.028*direction,0.53,2.52);
  const orbit=yaw+0.123*Math.sin(t*0.81);
  camera.position.set(Math.sin(orbit)*9.65,1.69+0.18*Math.sin(t*0.85),Math.cos(orbit)*9.65);
  camera.lookAt(0,1.06,0);
  // In idle playback the courier hops to catch an ember. Taking control
  // stops the idle hop. Gravity describes the same parabola in both modes.
  if(!manual && tick%402===118) jump=t;
  const leap= Math.max(0,(t-jump)*(0.8-(t-jump))*5.8);
  const gait=direction*Math.sin(t*12.6);
  hare.position.set(position,0.306+leap+0.055*Math.abs(gait),0.76);
  hare.rotation.y=-0.37+0.11*Math.sin(t*1.24)+direction*0.49;
  hood.rotation.set(-0.028+Math.sin(t*2.1)*0.053,Math.sin(t*1.4)*0.24,Math.sin(t*1.7)*0.08);
  feet[0].rotation.x=gait*0.59-leap*0.46;
  feet[1].rotation.x=-gait*0.59+leap*0.32;
  for(const [i,ear] of ears.entries()) ear.rotation.x=(0.06+i*0.1)*Math.sin(t*3.6+0.9*i);
  for(const eye of eyes) eye.scale.y=0.1*Math.min(1,0.06+Math.abs((t+0.92)%3.3-1.65)*12);
  flame.rotation.z=0.17*Math.sin(t*3.16)+0.27*gait;
  flame.localToWorld(heart.position.set(0,-0.3,0));
  heart.intensity=3.2+0.26*Math.sin(t*7);
  for(const [i,pane] of glass.entries()) pane.rotation.y=Math.sin(i*1.1+t*1.46)*0.43;
  for(const [i,e] of motes.entries()){
    const a=i*13.25+0.68*t,r=0.36+(i*117%49)/23;
    const x=i%3?-1.54:1.25;
    e.position.set(x+r*Math.cos(a),0.07+(i*0.387+0.43*t)%2.83,Math.sin(a)*r+0.1);
  }
  for(const [i,puff] of haze.entries()){
    const k=(t*0.31+i/haze.length)%1;
    puff.position.set(-3.92+0.88*k*k+0.23*Math.sin(4*k+t),1.49+k*1.55,1.83+k*0.47);
    puff.scale.set(0.32+k*0.99,0.39+k*0.71,1);
  }
  dust.rotation.y=t*0.09;
  for(let i=0;i<fall.count;i++){
    const h=(i*0.371+t*(0.175+0.022*(i%4)))%1,z=i*2.76;
    const side=i%2?1:-1;
    const x=side*(4.42+Math.sin(z)*1.67)+wind.value*(h*-2.4+0.55*Math.cos(z+t*1.9));
    drift.position.set(x,3.82-h*3.87,0.55+Math.cos(z*0.473)*2.79+0.34*Math.sin(z+t));
    drift.rotation.set(1.56*t+i,0.55*t+z,0.68*Math.cos(t*3.15+z));
    drift.scale.set(0.053,0.023,0.008);
    drift.updateMatrix();
    fall.setMatrixAt(i,drift.matrix);
  }
  fall.instanceMatrix.needsUpdate = true;
  renderer.setRenderTarget(hdr);
  renderer.render(scene,camera);
  renderer.setRenderTarget(null);
  finish.render();
  if(!paused) tick++;
});
