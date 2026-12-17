// Frostfire — an ordinary Three.js WebGPU entry. No renderer hooks, external
// assets, custom ray shaders or CPU readback of the particle simulation.
import * as T from "three/webgpu";
import { Fn, billboarding, float, hash, instanceIndex, instancedArray, mix, mx_noise_float, pass,
  spritesheetUV, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { softParticles } from "three/addons/tsl/utils/SoftParticles.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { LineSegments2 } from "three/addons/lines/webgpu/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const renderer = new T.WebGPURenderer({antialias:false});
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.toneMapping=T.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.12;

const scene=new T.Scene();
scene.name="Frostfire";
scene.background=new T.Color(0x030616);
const camera=new T.PerspectiveCamera(31,innerWidth/innerHeight,.08,95);
const view=pass(scene,camera);
const beauty=view.getTextureNode();
const light=bloom(beauty,.26,.34,1.03);
const clock=uniform(0), impulse=uniform(0), shimmer=uniform(1);
const screen=uv().sub(.5);
const vignette=screen.length().pow(2).mul(1.22).oneMinus();
// Distort the composited color only. A framebuffer sample has no independent
// off-screen depth or UV to use at the next ray hit.
const waveCenter=uniform(new T.Vector2()), plumeCenter=uniform(new T.Vector2());
const zoom=uniform(1), aspect=uniform(innerWidth/innerHeight);
const shock=uniform(0);
const factor=vec2(aspect,1).mul(zoom);
const delta=uv().sub(waveCenter).mul(factor);
const distance2D=delta.length();
const front=distance2D.sub(shock.mul(.289)).abs().mul(-52).add(1).saturate();
const ripple=delta.mul(front.mul(shock.oneMinus()).mul(-.096));
const plume=uv().sub(plumeCenter).mul(factor).mul(vec2(4.9,3.1));
const heat=plume.length().oneMinus().saturate().mul(.011);
const flow=mx_noise_float(vec3(plume.mul(6).sub(vec2(0,clock.mul(1.7))),clock.mul(.78)));
const displaced=uv().add(vec2(flow.mul(heat),0).add(ripple).mul(shimmer).div(factor));
const pipeline=new T.RenderPipeline(renderer,vec4(beauty.sample(displaced).rgb.add(light.rgb).mul(vignette),1));
const {sin,cos,PI,pow,exp} = Math;
const tau=PI*2, point=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
let seed=734951;
const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
const brass=0xac753a, frost=0x32daff, ember=0xff4c0b;
const hot=-3.18,cold=3.18;
const metal=(color:number,m=.48,r=.35)=>new T.MeshStandardMaterial({color,metalness:m,roughness:r});
const glow=(color:number,k=1)=>new T.MeshBasicMaterial({color:new T.Color(color).multiplyScalar(k)});
const rock=metal(0x242136,.39,.39),rim=metal(brass,.68,.22);
function node(parent:T.Object3D,name:string,x=0,y=0,z=0) {
  const o=new T.Group();o.name=name;o.position.set(x,y,z);parent.add(o);return o;
}
function mesh(parent:T.Object3D,name:string,g:T.BufferGeometry,m:T.Material,x=0,y=0,z=0,shadow=true){
  const o=new T.Mesh(g,m);o.position.set(x,y,z);o.name=name;
  o.castShadow=o.receiveShadow=shadow;parent.add(o);return o;
}
const ring=(radius:number,width:number,angle=tau)=>new T.TorusGeometry(radius,width,6,Math.max(16,Math.ceil(radius*40*angle/tau)),angle);
const disk=(r:number,r2:number,h:number,n=96)=>new T.CylinderGeometry(r,r2,h,n);
function joined(parent:T.Object3D,name:string,geos:T.BufferGeometry[],m:T.Material,shadow=true){
  const g=mergeGeometries(geos,false);
  for(const part of geos)part.dispose();
  return mesh(parent,name,g,m,0,0,0,shadow);
}
function carpet(w:number,h:number,pixel:(u:number,v:number,x:number,y:number)=>number[]) {
  const data=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const p=pixel(x/w,y/h,x,y);
    for(let j=0;j<4;j++) data[4*(y*w+x)+j]=Math.round(255*Math.min(1,Math.max(0,p[j]??1)));
  }
  const map=new T.DataTexture(data,w,h);
  map.minFilter=map.magFilter=T.LinearFilter;
  map.needsUpdate=true;
  return map;
}
const lanterns:T.PointLight[]=[];
for(const side of [-1,1]){
  const source=new T.PointLight(side<0?0xff6120:0x48ceff,16,8,2);
  source.position.set(side*3,1.9,1.18);
  source.castShadow=true;
  scene.add(source);lanterns.push(source);
}
const moon=new T.DirectionalLight(0x96baff,1.58);
moon.position.set(2,7,-4);moon.castShadow=true;
const fill=new T.DirectionalLight(0xffcc95,.88);fill.position.set(-3,7,4);
scene.add(moon,fill,new T.HemisphereLight(0x8699c3,0x413835,.73));

const set=node(scene,"Caldera");
const sky=carpet(1280,640,(u,v)=>{
  const x=u-.5,y=v-.5;
  const w=y+.011*sin(x*86)+.008*sin(71*y+46*x)+.004*cos(370*y-42*x);
  const haze=Math.max(0,.8-1.8*Math.abs(x))*exp(-Math.abs(w)*13);
  const star=random()>.9975?pow(random(),3):0;
  const tint=exp(-Math.abs(x+.17)*9-18*Math.abs(y));
  const flake=.003*random();
  return [.002+.04*haze+.072*tint+star,.005+.069*haze+star+flake,.021+.15*haze+star+flake];
});
mesh(set,"Night sky",new T.PlaneGeometry(72,36),new T.MeshBasicMaterial({map:sky}),0,1.4,-28,false);
for(let j=0;j<3;j++){
  const rangeG:T.BufferGeometry[]=[];
  for(let k=0;k<66;k++){
    const x=(k-33)*.64+random();
    const h=.6+random()*3+Math.min(Math.abs(x)*.35,4);
    rangeG.push(new T.ConeGeometry(2+random(),h,5).rotateY(random()*tau)
      .rotateZ((random()-.5)*.45).translate(x,h*.5-.7,-17+j*2.2+random()));
  }
  joined(set,"Distant peaks",rangeG,glow([0x26325a,0x111933,0x070c1a][j]),false);
}
const obsidian=metal(0x151629,.56,.34);
const spires:T.BufferGeometry[]=[],ribs:T.BufferGeometry[]=[],windows:T.BufferGeometry[]=[];
for(const side of [-1,1]){
  for(let i=0;i<25;i++){
    const x=side*(1.8+i*.49),z=-7.8+random()*.6;
    const y=.3+random()*.35+Math.max(0,i-3)*.22;
    spires.push(disk(.09,.23,y,6).translate(x,y*.5,z),new T.ConeGeometry(.1,.67,6).translate(x,y+.34,z));
    if(i%3===1)windows.push(new T.OctahedronGeometry(.046).scale(1,2,1).translate(x,y+.68,z));
  }
  for(let j=0;j<5;j++){
    const x=side*(6.2+j*.95),z=-1.2-j*1.55,h=8+j;
    spires.push(disk(.25,.47,h,8).translate(x,h*.5,z));
    for(let i=0;i<5;i++)ribs.push(disk(.5-i*.015,.52-i*.015,.08,8).translate(x,.5+i*.13,z));
    ribs.push(disk(.4,.39,.24,8).translate(x,4.8,z));
    windows.push(new T.BoxGeometry(.038,3.36,.02).translate(x,2.87,z+.402));
    for(let k=0;k<3;k++) {
      const arc=ring(2.8+.19*k,.058,k===0?PI*.5:1.36);
      if(side<0)arc.rotateY(PI);
      ribs.push(arc.translate(x-side*3.15,3.3,z));
    }
  }
}
joined(set,"Columns",spires,obsidian,false);
joined(set,"Bronze vaults",ribs,rim,false);
joined(set,"Beacon slits",windows.map(g=>g.index?g.toNonIndexed():g),glow(0xf9a854,1.36),false);
const floor=metal(0x8796ad,.96,.035);
const ripples=carpet(512,512,(u,v)=>{
  const a=sin(u*24+v*170+cos(u*45+v*59)*1.3)+.42*sin(v*278-u*46);
  return [.5+.018*sin(u*140+v*40),.5+.035*a,1];
});
ripples.wrapS=ripples.wrapT=T.RepeatWrapping;
ripples.repeat.set(6,6);
floor.normalMap=ripples;floor.normalScale.set(.09,.105);
mesh(set,"Black water",new T.PlaneGeometry(88,86).rotateX(-PI/2),floor,0,0,0,false).receiveShadow=true;

const orbit=node(set,"The meridian",0,2.99,-4.6);
const dial=node(orbit,"Sundial");
const halo:T.BufferGeometry[]=[ring(2.51,.012),ring(2.3,.006),ring(2.44,.004),ring(1.93,.006)];
const ivory=glow(0xffc47c,1.82);
for(let i=0;i<144;i++){
  const a=tau*i/144;
  halo.push(new T.BoxGeometry(i%6===0?.021:.009,i%6===0?.16:.047,.011).translate(0,2.38,0).rotateZ(a));
  if(i%18===0){
    halo.push(new T.OctahedronGeometry(.066).scale(1,3,1).translate(0,2.54,0).rotateZ(a));
    halo.push(ring(.11,.012).translate(0,2.54,0).rotateZ(a));
  }
}
joined(dial,"Celestial bearings",halo.map(g=>g.index?g.toNonIndexed():g),glow(0xa98969,.98),false);
lightRing(orbit,1.32,.036,ivory);
function lightRing(parent:T.Object3D,r:number,w:number,m:T.Material){
  return mesh(parent,"Corona",ring(r,w),m,0,0,0,false);
}
const coronaG:T.BufferGeometry[]=[];
for(let j=0;j<290;j++){
  const len=.02+random()**5*.31;
  coronaG.push(new T.BoxGeometry(.006+random()*.01,len,.01).translate(0,1.31+len*.5,-.02).rotateZ(j*tau/290));
}
joined(orbit,"Eclipse rays",coronaG,glow(0xf7ae64,1.2),false);
mesh(orbit,"Occluder",new T.CircleGeometry(1.307,128),glow(0x070915),0,0,-.045,false);
const signs:T.Group[]=[];
for (const side of [-1,1]) {
  const x=side*cold;
  const base=node(set,"Dais",x,0,0);
  const color=side<0?ember:frost, lamp=glow(color,3.6);
  const basalt:T.BufferGeometry[]=[disk(1.89,2.02,.19,12).translate(0,.095,0),disk(1.54,1.7,.2,12).translate(0,.25,0)];
  const edging:T.BufferGeometry[]=[disk(1.91,1.93,.031,12).translate(0,.193,0),disk(1.55,1.6,.044,12).translate(0,.332,0)];
  const tracer:T.BufferGeometry[]=[ring(1.37,.026).rotateX(-PI/2).translate(0,.37,0),ring(1.16,.012).rotateX(-PI/2).translate(0,.357,0)];
  for(let i=0;i<24;i++){
    const a=tau*i/24;
    if(i%2===0) {
      basalt.push(new T.BoxGeometry(.86,.22,.4).translate(0,.19,1.71).rotateY(a));
      edging.push(new T.BoxGeometry(.13,.25,.49).translate(0,.2,1.71).rotateY(a));
      tracer.push(new T.BoxGeometry(.052,.116,.032).translate(0,.19,1.958).rotateY(a));
    }
    tracer.push(new T.BoxGeometry(.014,.02,i%3?.16:.48).translate(0,.355,.99).rotateY(a));
  }
  joined(base,"Basalt",basalt,rock);
  joined(base,"Dais trim",edging,rim);
  joined(base,"Inlays",tracer,lamp,false);
  const sign=node(base,"Orbit",0,1.68,-.75);signs.push(sign);
  sign.rotation.x=.21;
  const arcs:T.BufferGeometry[]=[];
  for(let k=0;k<5;k++) {
    arcs.push(ring(1.93,.019,PI*.34).rotateZ(k*tau/5));
    arcs.push(ring(2.02,.007,PI*.22).rotateZ(k*tau/5+.12));
  }
  joined(sign,"Elemental arcs",arcs,glow(color,2.15),false);
}
const debris:T.BufferGeometry[]=[];
for (let i=0;i<124;i++) {
  const side=i%2?1:-1;
  const x=side*(4.25+random()*6),z=random()*11-6,r=.065+random()**4*.49;
  debris.push(new T.DodecahedronGeometry(r,0).scale(1,.76,1).rotateY(random()*PI).translate(x,.03,z));
}
joined(set,"Broken shore",debris,obsidian);

const fire=node(scene,"Magma",hot,1.85,0);
const crust=new T.IcosahedronGeometry(.737,2);
const pos=crust.getAttribute("position");
const scratch=point();
for(let k=0;k<pos.count;k+=3){
  const center=point();
  for(let j=0;j<3;j++)center.add(scratch.fromBufferAttribute(pos,k+j));
  center.multiplyScalar(1/3);
  const height=.98+random()*.14;
  for(let j=0;j<3;j++){
    scratch.fromBufferAttribute(pos,k+j).lerp(center,.09+random()*.12).multiplyScalar(height);
    pos.setXYZ(k+j,scratch.x,scratch.y,scratch.z);
  }
}
crust.computeVertexNormals();
mesh(fire,"Lava crust",crust,metal(0x1a1520,.43,.41));
mesh(fire,"Luminous fissures",new T.IcosahedronGeometry(.714,3),glow(0xff6f0b,4.75),0,0,0,false);
const ice=node(scene,"Glacier",cold,.36,0);
const shards:T.BufferGeometry[]=[], frostLines:T.BufferGeometry[]=[];
const iceBlue=0x45acfa;
function crystal(x:number,z:number,r:number,h:number,tilt:number,yaw:number,quality:number) {
  const g=new T.BufferGeometry();
  const pins:number[]=[],colors:number[]=[];
  const base=Array.from({length:6},(_,i)=>point(r*cos(i*PI/3),-.1,r*sin(i*PI/3)));
  const top=base.map(p=>p.clone().multiplyScalar(.83+random()*.21).setY(h*(.64+random()*.16)));
  const apex=point(r*.28,h,r*.07);
  const tri=(a:T.Vector3,b:T.Vector3,c:T.Vector3,tint:T.Color,grad:number[])=>{
    for (const [i,v] of [a,b,c].entries()){
      pins.push(v.x,v.y,v.z);
      colors.push(...tint.clone().multiplyScalar(grad[i]).toArray());
    }
  };
  const rot=new T.Matrix4().makeRotationY(yaw).multiply(new T.Matrix4().makeRotationZ(tilt));
  rot.setPosition(x,0,z);
  for(let i=0;i<6;i++){
    const j=(i+1)%6;
    const hue=new T.Color(0x0d54cb).lerp(new T.Color(0x99fcff),random()**1.6);
    tri(base[i],top[i],top[j],hue,[.2,1,1.42]);
    tri(base[i],top[j],base[j],hue,[.4,1.08,.28]);
    tri(top[i],apex,top[j],hue,[1.04,2.3,1.5]);
    if(quality && (i%2===0 || quality>1)){
      const path=new T.LineCurve3(top[i],apex);
      frostLines.push(new T.TubeGeometry(path,1,.009,4).applyMatrix4(rot));
      if(i%2===0)frostLines.push(new T.TubeGeometry(new T.LineCurve3(base[i],top[i]),1,.008,4).applyMatrix4(rot));
    }
  }
  g.setAttribute("position",new T.Float32BufferAttribute(pins,3));
  g.setAttribute("color",new T.Float32BufferAttribute(colors,3));
  g.computeVertexNormals();
  g.applyMatrix4(rot);
  shards.push(g);
}
crystal(.1,-.11,.578,3.76,-.085,.5,2);
for(let j=0;j<34;j++){
  const angle=tau*j/13;
  const d=.34+random()*.58;
  const height=j<10?1.6+random()*1.23:.42+random()*1.45;
  crystal(-d*cos(angle),d*sin(angle),.09+height*.077,height,(.24+random()*.53),angle,height>1.3?1:0);
}
const iceMaterial=new T.MeshPhysicalMaterial({color:0xb2f5ff,vertexColors:true,metalness:.31,roughness:.16,
  clearcoat:.78,clearcoatRoughness:.07,emissive:0x003361,emissiveIntensity:.61});
joined(ice,"Glacial facets",shards,iceMaterial);
joined(ice,"Crystal ridges",frostLines,glow(0x97ffff,2.02),false);
const floes=node(scene,"Orbiting ice",cold,2,0);
const lava=node(scene,"Orbiting embers",hot,1.99,0);
const cloudlets:T.Mesh[]=[];
const clearIce=new T.MeshPhysicalMaterial({color:0x5de7ff,roughness:.08,metalness:.06,transmission:.68,
  ior:1.38,thickness:.18,dispersion:.48,attenuationColor:0x41aaff,attenuationDistance:1.2});
const jewel=new T.OctahedronGeometry(.14);
for (let j=0;j<64;j++){
  const side=j%2;
  const a=j*2.4,d=1.1+random()*.87;
  const mat=side?j%5===1?clearIce:glow(iceBlue,1.64):j%4===0?rock:glow(ember,2.43);
  const o=mesh(side?floes:lava,"Shard",jewel,mat,cos(a)*d,random()*3.43-1.43,sin(a)*d,false);
  o.scale.setScalar(.2+random()**2*.8);o.scale.y*=side?2.3:1.38;
  o.rotation.set(random(),random(),random());cloudlets.push(o);
}

const effects=node(scene,"Elements");
const luminous=()=>new T.SpriteNodeMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending,
  side:T.DoubleSide,forceSinglePass:true});
function particles(name:string,m:T.SpriteNodeMaterial,count:number,x=0,y=0,z=0) {
  const o=new T.Sprite(m);
  o.position.set(x,y,z);o.name=name;o.count=count;o.frustumCulled=false;
  effects.add(o);return o;
}
const id=float(instanceIndex);
const wave=clock.mul(tau/12);
const radial=uv().sub(.5).mul(2).length().oneMinus().saturate();
const fireSheet=luminous();
fireSheet.vertexNode=billboarding({horizontalRotation:true});
fireSheet.colorNode=Fn(()=>{
  const p=uv().sub(vec2(.5,0)).mul(vec2(2,1)).toVar();
  const q=vec3(p.x.mul(3.51),p.y.mul(2.9).sub(clock.mul(1.5)),clock.mul(.52)).toVar();
  const wind=mx_noise_float(q).toVar();
  const curl=mx_noise_float(q.mul(2.21).add(wind.mul(.7))).toVar();
  const grit=mx_noise_float(q.mul(5.14).add(curl)).toVar();
  const x=p.x.add(wind.mul(.32)).add(curl.mul(.17)).add(grit.mul(.053)).toVar();
  const plume=vec2(x.mul(1.36),p.y.sub(.27).mul(1.33)).length().pow(2).oneMinus()
    .sub(p.y.mul(.26)).add(wind.mul(.37)).add(curl.mul(.28)).add(grit.mul(.32)).toVar();
  const mask=plume.smoothstep(.07,.27).mul(p.y.smoothstep(0,.21))
    .mul(p.y.oneMinus().smoothstep(0,.14)).mul(p.x.abs().oneMinus().smoothstep(0,.27));
  const color=mix(vec3(1,.019,.002),vec3(2.4,.255,.004),plume.smoothstep(.27,.63));
  return vec4(color.add(vec3(2.5,1.44,.088).mul(plume.smoothstep(.54,1.2))),mask);
})();
particles("Column of flame",fireSheet,1,hot,2.54,-.33).scale.set(3.56,4.48,1);

const flares=luminous();
const phase=id.mul(2.39996),orbitAngle=phase.add(wave.mul(3));
const rise=clock.mul(.5).add(id.mul(.2351)).fract();
const orbitR=rise.mul(PI).sin().mul(.55).add(.46);
flares.positionNode=vec3(orbitAngle.cos().mul(orbitR),rise.mul(2.54),orbitAngle.sin().mul(orbitR).mul(.77));
flares.scaleNode=vec2(.52,1.3).mul(rise.mul(PI).sin().add(.16));
flares.rotationNode=orbitAngle.sin().mul(.47);
flares.colorNode=Fn(()=>{
  const u=uv().sub(.5).mul(2);
  const streak=mx_noise_float(vec3(u.x.mul(2),u.y.sub(clock.mul(4)),id.mul(1.7))).toVar();
  const distance=vec2(u.x.add(streak.mul(.43)),u.y).length().toVar();
  const k=distance.oneMinus().mul(1.1).add(streak.mul(.28)).saturate();
  return vec4(vec3(2,.31,.012),k.mul(radial).mul(2));
})();
particles("Licks of fire",flares,18,hot,.64);

// The two compute dispatches feed their sprite attributes without crossing the CPU.
function flurry(frozen:boolean,count:number) {
  const center=frozen?cold:hot;
  const positions=instancedArray(count,"vec3"),rgba=instancedArray(count,"vec4");
  const simulate=Fn(()=>{
    const u=hash(instanceIndex),v=hash(instanceIndex.add(17351)),w=hash(instanceIndex.add(2384427));
    const life=clock.mul(.25).add(u).fract().toVar();
    const angle=v.mul(tau).add(life.mul(frozen?-7:7)).toVar();
    const radius=w.mul(w).mul(1.82).add(frozen?1.25:.85).add(life.mul(.32)).toVar();
    const x=angle.cos().mul(radius).add(life.mul(17).add(id).sin().mul(.19));
    const h=frozen?life.oneMinus():life;
    const y=h.mul(5).add(v.mul(.5)).add(angle.sin().mul(.22));
    const z=angle.sin().mul(radius).mul(.9);
    positions.element(instanceIndex).assign(vec3(x,y,z));
    const energy=mix(frozen?vec3(.04,.55,1.7):vec3(1.62,.05,.001),
      frozen?vec3(.74,1.83,3.5):vec3(5.1,1.82,.064),v);
    const glow=life.mul(PI).sin().mul(.89).mul(w.mul(4).add(clock.mul(9)).add(id).sin().mul(.33).add(.66));
    rgba.element(instanceIndex).assign(vec4(energy,glow));
  })().compute(count);
  const m=luminous();
  m.positionNode=positions.toAttribute();
  const attr=rgba.element(instanceIndex);
  const size=id.mul(1.6697).sin().mul(.5).add(.5).pow(4).mul(.043).add(.019);
  m.scaleNode=vec2(size,size.mul(frozen?1.24:2.06));
  m.rotationNode=wave.mul(frozen?3:0).add(id.mul(1.67).sin().mul(.69));
  m.colorNode=attr;
  const q=uv().sub(.5).abs();
  const star=q.x.min(q.y).mul(-17).add(1).saturate().mul(.61);
  m.opacityNode=frozen?radial.mul(.52).add(radial.mul(star)):radial;
  particles(frozen?"Spindrift":"Embers",m,count,center);
  return simulate;
}
const simulation=[flurry(false,784),flurry(true,720)];

// A generated 4x4 flipbook. Every cell has a transparent border, including
// the last one, so linear filtering can never show an adjacent frame.
const atlas=carpet(512,512,(_u,_v,i,j)=>{
  const cell=(i>>7)+4*(3-(j>>7));
  const age=cell/15;
  const x=(i%128-63.5)/64,y=(j%128-63.5)/64;
  const u=x+sin(y*5+age*5)*.09;
  const v=y+cos(x*4-age*6)*.08;
  const shape=Math.max(0,1-(u*u+v*v)*1.34);
  let gas=.5;
  for(let f=3;f<100;f*=2.11){
    gas+=sin(f*u+sin(f*v+7*age))*sin(f*v+cos(f*u+age*5))/f;
  }
  const opacity=shape*shape*Math.min(1,gas*1.6);
  return [1,1,1,opacity];
});
for(const frozen of [false,true]) {
  const mist=new T.SpriteNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true});
  const life=clock.mul(.25).add(id.mul(.35717)).fract();
  const a=phase.add(life.mul(frozen?-4:2.5));
  const d=frozen?life.mul(1.54).add(1):life.mul(.75).add(.74);
  const v=frozen?life.mul(.78).add(.45):life.mul(2.4).add(2.7);
  mist.positionNode=vec3(a.cos().mul(d),v,a.sin().mul(d));
  mist.scaleNode=vec2(frozen?1.96:1.74,frozen?1.1:1.7).mul(life.add(.5));
  mist.rotationNode=life.mul(.53).add(id);
  const tint=frozen?vec3(.26,.64,.99):mix(vec3(1,.29,.04),vec3(.17,.11,.15),life);
  const frame=spritesheetUV(vec2(4,4),uv(),life.mul(16).floor());
  mist.colorNode=vec4(tint,texture(atlas,frame).a);
  mist.opacityNode=softParticles({opacity:life.mul(PI).sin().mul(frozen?.47:.28),distance:.3,contrast:1.5});
  const o=particles(frozen?"Rime":"Smoke",mist,19,frozen?cold:hot);
  o.renderOrder=-1;
}

// A strip with vertex displacement and a travelling dissolve. Its silhouette
// is also used by secondary rays, including when seen under the platforms.
for (const frozen of [false,true]){
  const ribbon=new T.MeshBasicNodeMaterial({transparent:true,side:T.DoubleSide,forceSinglePass:true,
    depthWrite:false,blending:T.AdditiveBlending});
  const u=uv().x, v=uv().y.sub(.5),s=frozen?1:-1;
  const along=u.mul(PI).sin();
  const frequency=u.mul(frozen?5:-6).add(wave.mul(frozen?-4:5));
  const distance=frequency.sin().mul(frozen?.49:-.46).mul(along).add(v.mul(.48));
  ribbon.positionNode=vec3(u.mul(3.07*s),distance.add(1.91),
    along.mul(frequency.cos().mul(.25)).add(.45));
  const drift=u.sub(clock.mul(.5));
  const turbulence=mx_noise_float(vec3(drift.mul(8),v.mul(3.2),clock.mul(.3)));
  const band=v.add(turbulence.mul(.14)).abs();
  const field=band.mul(-2).add(1).saturate().pow(3).mul(v.abs().mul(-2).add(1));
  const tint=frozen?vec3(.05,1.1,3.9):vec3(4.6,.33,.02);
  ribbon.colorNode=vec4(tint.mul(impulse.mul(.71).add(1)),field.mul(turbulence.add(1.12)));
  ribbon.maskNode=turbulence.add(u.mul(9).add(wave.mul(7)).sin().mul(.25)).greaterThan(-.39);
  const o=mesh(effects,frozen?"Glacial current":"Prominence",new T.PlaneGeometry(1,1,84,2),ribbon,0,0,0,false);
  o.frustumCulled=false;
}

// Line segments share one interleaved position buffer. Animate its contents
// without replacing the attribute or rebuilding a graph each frame.
function filament(secondary:boolean) {
  const steps=secondary?21:38;
  const arcs=secondary?6:2;
  const g=new LineSegmentsGeometry();
  const p=new Float32Array(6*steps*arcs);
  const colors:number[]=[];
  for(let j=0;j<arcs;j++)for(let i=0;i<steps;i++){
    const left=(j%2)===0;
    const light=secondary?1.65:5.3;
    const c=(left?new T.Color(1,.38,.035):new T.Color(.12,.76,1)).multiplyScalar(light);
    colors.push(...c.toArray(),...c.toArray());
  }
  g.setPositions(p);
  g.setColors(colors);
  const m=new T.Line2NodeMaterial({vertexColors:true,linewidth:secondary?1.1:2.4,alphaToCoverage:false});
  const o=new LineSegments2(g,m);
  o.name=secondary?"Forks":"Lightning";
  o.frustumCulled=false;
  effects.add(o);
  const start=g.getAttribute("instanceStart"), end=g.getAttribute("instanceEnd");
  return function draw(t:number,power:number) {
    m.linewidth=(secondary?.0015:.0039)*innerHeight*(1+power*.72);
    for(let j=0;j<arcs;j++) {
      const sign=j%2?1:-1;
      const branch=(j>>1)+1;
      const phase=t*(j%2?5:4)*tau/12;
      const flash=Math.floor(t*(secondary?13:11));
      for(let i=0;i<=steps;i++){
        const u=i/steps,lift=sin(PI*u);
        const bend=sin(u*4+phase+branch*1.71)*lift;
        const fine=sin((flash+i*123+j*8371)*43.31)*cos((i*76+flash)*61.17);
        const x=3.15*sign*u;
        const y=1.9+lift*(.088*sin(u*21+phase*3)+fine*(secondary?.22:.134))+
          bend*(secondary?.73:.22)+(secondary?.33*(branch-2)*u:0);
        const z=.47+.36*lift*cos(u*8-phase+j);
        const index=j*steps+i;
        if(i<steps)start.setXYZ(index,x,y,z);
        if(i>0)end.setXYZ(index-1,x,y,z);
      }
    }
    start.needsUpdate=true;
  };
}
const current=filament(false),forks=filament(true);

const core=luminous();
core.colorNode=Fn(()=>{
  const p=uv().sub(.5).mul(2).toVar();
  const r=p.length().toVar();
  const envelope=r.oneMinus().saturate().toVar();
  const cross=p.y.mul(17).abs().oneMinus().saturate().pow(4).mul(1.27);
  const sparkle=p.x.mul(12).abs().oneMinus().saturate().pow(3).mul(.6);
  const glow=envelope.pow(7).mul(7).add(cross).add(sparkle);
  const tint=mix(vec3(2.4,.34,.11),vec3(.05,.69,2.9),p.x.mul(2.4).add(.5).saturate());
  return vec4(tint.add(.45),glow.mul(envelope).mul(impulse.mul(2).add(.9)));
})();
particles("Contact",core,1,0,1.9,.59).scale.setScalar(1.89);

const pulse=luminous();
const hitTime=shock.mul(.6).add(.4);
const direction=phase.add(phase.mul(7).sin().mul(.4));
const length=id.mul(23.15).sin().abs().mul(1.78).add(.89);
const radialDir=vec2(direction.cos(),direction.sin());
const radius=length.mul(shock.mul(1.6).oneMinus().max(0).pow(3).oneMinus());
pulse.positionNode=vec3(radialDir.mul(radius),phase.sin().mul(radius).mul(.36));
pulse.scaleNode=vec2(.03,.32).mul(hitTime.oneMinus().mul(2.5)).mul(id.mul(7).sin().mul(.47).add(1));
pulse.rotationNode=direction.sub(PI/2);
pulse.colorNode=vec4(mix(vec3(6.2,2.7,.14),vec3(.14,3.33,6.4),radialDir.x.mul(3).add(.5).saturate()),radial.mul(shock.oneMinus()));
particles("Burst",pulse,138,0,1.9,.62);
const shockwave=luminous();
const ringR=radial.oneMinus().sub(.81).abs().mul(-34).add(1).saturate().pow(2);
shockwave.scaleNode=vec2(shock.mul(5.52).add(.35));
shockwave.opacityNode=ringR.mul(shock.oneMinus());
shockwave.colorNode=vec3(1,.63,.47).add(impulse);
particles("Wave front",shockwave,1,0,1.9,.56);

const dust=new T.VolumeNodeMaterial();
dust.steps=40;
dust.blending=T.AdditiveBlending;
dust.offsetNode=float(.5);
dust.scatteringNode=()=>vec3(0);
Object.assign(dust,{scatteringEmissiveNode:({positionRay}:{positionRay:T.Node<"vec3">})=>{
  const p=positionRay.sub(vec3(0,1.9,.46));
  const wind=mx_noise_float(p.mul(4).sub(vec3(clock.mul(.5),clock,0)));
  const r=p.length().mul(1.32).add(wind.mul(.22));
  const field=r.oneMinus().saturate().pow(2);
  return mix(vec3(269,34,4),vec3(17,109,291),p.x.mul(2.7).add(.5).saturate())
    .mul(field).mul(impulse.mul(3).add(.66));
}});
const charge=mesh(effects,"Ionized gas",new T.SphereGeometry(.93,28,16),dust,0,1.9,.46,false);
charge.renderOrder=1;


// Animation uses a fixed tick to make paired recordings frame-exact.
let frame=0, paused=false, angle=1, trigger=-300, tour=false;
const ticks=360;
function move(n:number) {
  const f=n%ticks,t=f/30,a=tau*f/ticks;
  clock.value=t;
  const blast=Math.min((f+18)%90,n-trigger)/30;
  const power=exp(-blast*3.4);
  impulse.value=power;
  fire.rotation.set(.17*sin(a*3),a*2,cos(a));
  fire.position.y=1.85+.15*sin(a*4);
  ice.rotation.y=.13*sin(a*2);
  dial.rotation.z=a*.25;
  floes.rotation.y=-a;
  lava.rotation.y=a*2;
  for(const [i,o] of cloudlets.entries())o.rotation.z=i+a*(i%3+1);
  for(const [i,o] of signs.entries())o.rotation.z=a*(i?-1:1);
  lanterns[0].intensity=19+2*sin(a*36)+11*power;
  lanterns[1].intensity=17+1.1*sin(a*9)+14*power;
  current(t,power);forks(t,power);
  shock.value=Math.min(blast/.84,1);
  const shot=tour?[1,2,3,4,5,1][Math.floor(f/60)]:angle;
  switch(shot){
    case 2:
      camera.position.set(hot+2+1.4*sin(a),1.9+.4*cos(a*2),8.42);
      camera.lookAt(hot+.48,2.03,0);
      break;
    case 3:
      camera.position.set(cold-2+1.8*cos(a),2.29+.31*sin(a*2),8.32);
      camera.lookAt(cold-.34,2.04,0);
      break;
    case 4:
      camera.position.set(1.12*sin(a),.92+.24*cos(a),8.56);
      camera.lookAt(0,1.93,0);
      break;
    case 5:
      camera.position.set(-1.24*cos(a),1.71,10.5);
      camera.lookAt(0,-2.45,0);
      break;
    default:
      camera.position.set(1.13*sin(a),2.12+.29*sin(a*2),14.81-.57*sin(a*2));
      camera.lookAt(0,1.06,0);
  }
  camera.updateMatrixWorld();
  const project=(x:number,y:number,z:number,o:T.Vector2)=>{
    scratch.set(x,y,z).project(camera);
    o.set(.5+.5*scratch.x,.5+.5*scratch.y);
  };
  project(0,1.9,.46,waveCenter.value);
  project(hot,2.96,0,plumeCenter.value);
  zoom.value=camera.position.length()/14.8;
  aspect.value=camera.aspect;
}
window.addEventListener("keydown",e=>{
  if(e.repeat)return;
  if(/^Digit[1-5]$/.test(e.code)){angle=Number(e.code.slice(-1));tour=false}
  if(e.code==="Digit0")tour=true;
  if(e.code==="Space"){trigger=frame;paused=false}
  if(e.code==="KeyP")paused=!paused;
  if(e.code==="KeyR"){frame=0;trigger=-300}
  if(e.code==="KeyH")shimmer.value=1-shimmer.value;
});
window.addEventListener("resize",()=>{
  renderer.setSize(innerWidth,innerHeight);
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
});
move(0);
await view.compileAsync(renderer);
await renderer.setAnimationLoop(()=>{
  move(frame);
  renderer.compute(simulation);
  pipeline.render();
  if(!paused)frame++;
});
