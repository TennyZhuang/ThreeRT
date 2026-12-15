import {entry,policy} from './tuning.ts';
import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import {derbyStats,mobileTone} from "../tuning/derby/derby.ts";
import {installLighting,planarRoughness} from "../../runtime/lighting.ts";

const rapid={game:entry('derby'),preset:"rapid"};
const shadowScene={overrideMaterial:{isShadowPassMaterial:true}};
function fixture(boot:any=rapid) {
  const renderer:any={
    shadowMap:{transmitted:false},library:{fromMaterial:(m:any)=>m},
    _getShadowNodes:()=>({stock:true}),
    _renderObjects:(items:any[])=>items.slice(),
    compileAsync:()=>Promise.resolve(),render:()=>42,
  };
  policy(boot).afterDisplay?.(renderer,boot);
  policy(boot).afterDisplay?.(renderer,boot);
  return renderer;
}
function item(material:any,size:number,main:boolean) {
  const object=new T.Mesh(new T.BoxGeometry(),material);
  const geometry=object.geometry;
  geometry.setIndex(new T.Uint16BufferAttribute(new Uint16Array(size),1));
  geometry.setAttribute("dmg",new T.Float32BufferAttribute(new Float32Array(24),1));
  object.castShadow=true;
  object.receiveShadow=main;
  return {object,geometry,material,group:null};
}
function carMaterial() {
  const m=new T.MeshStandardNodeMaterial() as any;
  m.side=T.DoubleSide;
  m.map=new T.Texture();
  m.normalMap=new T.Texture();
  m.colorNode=N.mix(N.color(0x123456),N.color(0x654321),N.float(.5));
  m.setupLightingModel=()=>({specular:true});
  return m;
}

test("rapid Derby alone lowers square directional shadow maps before allocation",async()=>{
  for (const boot of [{}, {...rapid,preset:"mobile"},{...rapid,game:entry('arena')}]) {
    const r=fixture(boot);
    assert.equal(derbyStats(r),undefined);
  }
  const r=fixture(),scene=new T.Scene();
  const [first,active,wide,custom]=Array.from({length:4},()=>{
    const light=new T.DirectionalLight();
    light.castShadow=true;
    light.shadow.mapSize.set(2048,2048);
    scene.add(light);
    return light;
  });
  (active.shadow as any).map={};
  wide.shadow.mapSize.set(1024,512);
  (custom.shadow as any).filterNode={};
  await r.compileAsync(scene);
  assert.deepEqual(first.shadow.mapSize.toArray(),[512,512]);
  assert.equal(first.shadow.autoUpdate,true);
  assert.equal(active.shadow.mapSize.width,2048);
  assert.equal(wide.shadow.mapSize.width,1024);
  assert.equal(custom.shadow.mapSize.width,2048);
  assert.equal(r.render(scene),42);
  assert.equal(derbyStats(r)?.maps,1);
});

test("only redundant opaque shadow pieces are skipped, preserving the body, other actors and hooks",()=>{
  const r=fixture(),m=carMaterial(),other=carMaterial();
  const body=item(m,9000,true),trim=item(m,1200,false),separate=item(other,1200,false),custom=item(m,600,false);
  custom.object.onBeforeShadow=()=>{};
  const input=[trim,body,separate,custom];
  assert.deepEqual(r._renderObjects(input,null,{}),input);
  assert.deepEqual(r._renderObjects(input,null,shadowScene),[body,separate,custom]);
  assert.deepEqual(r._renderObjects([trim],null,shadowScene),[trim]);
  assert.equal(trim.object.castShadow,true);
  assert.equal(r._getShadowNodes(m).colorNode,null);
  r.shadowMap.transmitted=true;
  assert.deepEqual(r._renderObjects(input,null,shadowScene),input);
  assert.equal(r._getShadowNodes(m).stock,true);
  r.shadowMap.transmitted=false;
  m.alphaTest=.01;
  assert.deepEqual(r._renderObjects(input,null,shadowScene),input);
  assert.equal(r._getShadowNodes(m).stock,true);
  assert.equal(derbyStats(r)?.shadowsSkipped,1);
});

test("lighting simplification is local to shader construction, without replacing maps or live material values",()=>{
  const r=fixture(),m=carMaterial(),tex=m.normalMap;
  r._renderObjects([item(m,19002,true)],null,{});
  const lower=r.library.fromMaterial(m);
  assert.notEqual(lower,m);
  assert.equal(lower.setupLightingModel().specular,false);
  assert.equal(m.setupLightingModel().specular,true);
  assert.equal(lower.setupNormal().type,"ContextNode");
  assert.equal(m.setupNormal().scope,"normal");
  assert.equal(m.normalMap,tex);
  assert.equal(lower.colorNode,m.colorNode);
  m.transmissionNode={};
  assert.equal(r.library.fromMaterial(m),m);
});

test("only a verified flat disc can replace the tangent frame with an object-space swizzle",()=>{
  for (const valid of [false,true]) {
    const r=fixture(),g=new T.CircleGeometry(200,64);
    g.rotateX(-Math.PI/2);
    g.computeBoundingSphere();
    if (!valid) g.attributes.uv.setX(1,.12);
    const m=new T.MeshStandardNodeMaterial() as any;
    const original=m.normalNode=(N as any).normalMap(N.texture(new T.Texture()),N.vec2(1,1));
    const object=new T.Mesh(g,m);
    object.receiveShadow=true;
    r._renderObjects([{object,material:m,geometry:g}],null,{});
    const local=r.library.fromMaterial(m);
    if (valid) assert.equal(local.setupNormal().normalMapType,T.ObjectSpaceNormalMap);
    else assert.equal(local,m);
    assert.equal(m.normalNode,original);
    assert.equal(m.normalNode.normalMapType,T.TangentSpaceNormalMap);
    assert.equal(derbyStats(r)?.floors,valid?1:0);
    m.normalNode=null;
    assert.equal(r.library.fromMaterial(m),m);
  }
});

test("trim combines only contiguous identical transforms and keeps live vertex data across damage",()=>{
  const r=fixture(),m=carMaterial();
  const n=N as any;
  m.colorNode=n.mix(n.texture(m.map).rgb.mul(n.uniform(new T.Color())),n.vec3(.1,.2,.3),
    n.max(n.attribute("dmg","float").mul(.6),n.uniform(0)));
  const common=new T.BoxGeometry().attributes;
  const dmg=new T.Float32BufferAttribute(new Float32Array(24),1);
  const rows=[[0,1,2],[4,5,6],[2,1,0]].map(values=>{
    const geometry=new T.BufferGeometry();
    for(const name of ["position","normal","uv"]) geometry.setAttribute(name,common[name]);
    geometry.setAttribute("dmg",dmg);
    geometry.setIndex(values);
    const object=new T.Mesh(geometry,m);
    object.castShadow=true;
    return {object,geometry,material:m,group:null};
  });
  const draw=()=>r._renderObjects(rows,null,{});
  const first=draw();
  assert.equal(first.length,1);
  const proxy=first[0];
  assert.deepEqual(Array.from(proxy.geometry.index.array),[0,1,2,4,5,6,2,1,0]);
  assert.equal(proxy.geometry.attributes.dmg,dmg);
  dmg.setX(3,.8125);dmg.needsUpdate=true;
  assert.equal(draw()[0].geometry.attributes.dmg.getX(3),.8125);
  rows[1].object.position.y=.0000001;
  rows[1].object.updateMatrixWorld();
  assert.deepEqual(draw(),rows);
  for(const row of rows) {row.object.position.y=2;row.object.updateMatrixWorld();}
  assert.equal(draw()[0].object.matrixWorld.elements[13],2);
  rows[1].object.onBeforeRender=()=>{};
  assert.deepEqual(draw(),rows);
  Reflect.deleteProperty(rows[1].object,"onBeforeRender");
  rows[1].geometry.index!.needsUpdate=true;
  assert.deepEqual(draw(),rows);
  let released=0;
  proxy.geometry.addEventListener("dispose",()=>released++);
  rows[1].geometry.dispose();
  r.dispose();
  assert.equal(released,1);
  assert.equal(rows[0].geometry.attributes.dmg,dmg);
  assert.equal(derbyStats(r)?.trimGroups,1);
});

test("instance compaction preserves order, updates changed transforms and falls back for custom passes",()=>{
  const r=fixture(),camera=new T.PerspectiveCamera(45,16/9,.1,200);
  r.drawingPipeline={_frustum:new T.Frustum()};
  camera.coordinateSystem=T.WebGPUCoordinateSystem;
  camera.position.z=10;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const g=new T.BoxGeometry(),m=new T.MeshStandardMaterial();
  g.computeBoundingSphere();
  const o=new T.InstancedMesh(g,m,4);
  o.castShadow=o.receiveShadow=true;
  const xs=[0,100,1,120];
  const set=(i:number,x:number)=>o.setMatrixAt(i,new T.Matrix4().makeTranslation(x,0,0));
  xs.forEach((x,i)=>set(i,x));
  o.instanceMatrix.needsUpdate=true;
  const row={object:o,material:m,geometry:g},tail=item(carMaterial(),12,false);
  const rows=[row,tail];
  const draw=(scene:any={})=>r._renderObjects(rows,camera,scene);
  const [first,last]=draw();
  const proxy=first.object;
  const selected=()=>Array.from({length:proxy.count},(_,i)=>proxy.instanceMatrix.array[i*16+12]);
  assert.equal(last,tail);
  assert.notEqual(proxy,o);
  assert.equal(proxy.geometry,g);
  assert.equal(proxy.material,m);
  assert.deepEqual(selected(),[0,1]);
  assert.equal(draw()[0],first);
  assert.equal(derbyStats(r)?.instanceWrites,1);
  set(1,2);
  o.instanceMatrix.needsUpdate=true;
  draw();
  assert.deepEqual(selected(),[0,2,1]);
  camera.position.x=120;
  camera.updateMatrixWorld();
  draw();
  assert.deepEqual(selected(),[120]);
  camera.position.x=500;
  camera.updateMatrixWorld();
  assert.deepEqual(draw(),[tail]);
  assert.deepEqual(draw(shadowScene),rows);
  r.getRenderObjectFunction=()=>()=>{};
  assert.deepEqual(draw(),rows);
  r.getRenderObjectFunction=()=>null;
  camera.position.x=0;
  camera.updateMatrixWorld();
  o.position.x=1;
  o.updateMatrixWorld();
  assert.equal(draw()[0].object.matrixWorld.elements[12],1);
  o.setColorAt(0,new T.Color());
  assert.deepEqual(draw(),rows);
  assert.equal(o.count,4);
  let released=0;
  proxy.addEventListener("dispose",()=>released++);
  o.addEventListener("dispose",()=>assert.fail("source was disposed"));
  r.dispose();
  assert.equal(released,1);
});

test("sky comes after opaque geometry only in the main pass and obeys depth writes",()=>{
  const r=fixture();
  const m=new T.NodeMaterial();
  m.colorNode=N.color(0x336699);
  m.vertexNode=N.vec4(1);
  m.depthWrite=false;
  m.side=T.BackSide;
  const sky=item(m,12,false);
  (sky.object as any).isSkyMesh=true;
  const body=item(carMaterial(),9000,true),rows=[sky,body];
  assert.deepEqual(r._renderObjects(rows,null,{}),[body,sky]);
  assert.deepEqual(r._renderObjects(rows,null,shadowScene),rows);
  r.getRenderTarget=()=>({});
  assert.deepEqual(r._renderObjects(rows,null,{}),rows);
  r.getRenderTarget=()=>null;
  m.depthWrite=true;
  assert.deepEqual(r._renderObjects(rows,null,{}),rows);
});

test("particle RGBA sharing is restricted to identical sampled textures and UVs",()=>{
  const n=N as any;
  for (const option of ["match","texture","channel","lod"]) {
    const r=fixture(),g=new T.PlaneGeometry(),m=new T.MeshBasicNodeMaterial() as any;
    const tex=new T.Texture();
    const main=n.texture(tex,n.uv());
    let second=n.texture(option==="texture"?new T.Texture():tex,n.uv(option==="channel"?1:0));
    if(option==="lod") second=second.level(1);
    m.transparent=true;
    m.depthWrite=false;
    m.colorNode=main.rgb;
    m.opacityNode=second.a.mul(n.attribute("pAlpha","float")).mul(.8);
    const object=new T.InstancedMesh(g,m,2);
    g.setAttribute("pAlpha",new T.InstancedBufferAttribute(new Float32Array(2),1));
    r._renderObjects([{object,geometry:g,material:m}],null,{});
    const local=r.library.fromMaterial(m);
    if(option==="match") {
      assert.equal(local.colorNode,main);
      assert.equal(local.opacityNode.aNode,m.opacityNode.aNode.bNode);
      assert.equal(local.opacityNode.bNode,m.opacityNode.bNode);
      assert.equal(derbyStats(r)?.particles,1);
    } else assert.equal(local,m);
    assert.equal(m.colorNode,main.rgb);
  }
});

test("floor interpolates diffuse environment only and restores the builder on both success and throw",()=>{
  const r=fixture(),g=new T.CircleGeometry(200,64);
  g.rotateX(-Math.PI/2);
  g.computeBoundingSphere();
  const m=new T.MeshStandardNodeMaterial() as any;
  m.normalNode=(N as any).normalMap(N.texture(new T.Texture()),N.vec2(1,1));
  const object=new T.Mesh(g,m);
  object.receiveShadow=true;
  const diffuse={toVarying:()=>"vertex"},glossy={toVarying:()=>assert.fail("changed glossy")};
  m.setupEnvironment=()=>({setup:({context:c,fail}:any)=>{
    c.iblIrradiance.addAssign(diffuse);
    c.radiance.addAssign(glossy);
    if (fail) throw new Error("builder error");
  }});
  r._renderObjects([{object,geometry:g,material:m}],null,{});
  const local=r.library.fromMaterial(m);
  const output:any[]=[];
  const ibl={addAssign:(v:any)=>output.push(v)},radiance={addAssign:(v:any)=>output.push(v)};
  const context={iblIrradiance:ibl,radiance};
  const env=local.setupEnvironment({});
  env.setup({context});
  assert.equal(context.iblIrradiance,ibl);
  assert.equal(context.radiance,radiance);
  assert.deepEqual(output,["vertex",glossy]);
  assert.throws(()=>env.setup({context,fail:true}),/builder error/);
  assert.equal(context.iblIrradiance,ibl);
  assert.equal(derbyStats(r)?.vertexIBL,2);
});

test("mobile tone accepts only ACES filmic to sRGB and uses the caller's TSL graph",()=>{
  const n=N as any,raw=n.vec4(.05,.18,.5,.75),exposure=n.uniform(.42);
  for(const original of [raw,raw.renderOutput(T.LinearToneMapping,T.SRGBColorSpace),
    raw.renderOutput(T.ACESFilmicToneMapping,T.LinearSRGBColorSpace)]) {
    assert.equal(mobileTone(original,exposure,false),original);
  }
  const output=raw.renderOutput(T.ACESFilmicToneMapping,T.SRGBColorSpace);
  assert.equal(mobileTone(output,null,true),output);
  for(const opaque of [true,false]) {
    const result=mobileTone(output,exposure,opaque);
    assert.equal(result.isNode,true);
    assert.notEqual(result,output);
    assert.equal(output.colorNode,raw);
  }
});

test("only Derby's registered rapid lighting graph folds the geometric roughness of a flat floor",()=>{
  const r=fixture(),g=new T.CircleGeometry(200,64);
  g.rotateX(-Math.PI/2);
  g.computeBoundingSphere();
  class Standard extends (T.MeshStandardNodeMaterial as any) {}
  class Phong extends (T.MeshPhongNodeMaterial as any) {}
  class Lambert extends (T.MeshLambertNodeMaterial as any) {}
  const m:any=new Standard();
  policy(rapid);
  const register=installLighting(rapid);
  assert.equal(planarRoughness(m),undefined);
  register("isMeshStandardNodeMaterial",Standard);
  assert.equal(planarRoughness(m),undefined);
  register("isMeshLambertNodeMaterial",Lambert);
  register("isMeshPhongNodeMaterial",Phong);
  assert.equal(planarRoughness(m),.55);
  m.envMap=new T.Texture();
  assert.equal(planarRoughness(m),undefined);
  m.envMap=null;
  m.normalNode=(N as any).normalMap(N.texture(new T.Texture()),N.vec2(1,1));
  const object=new T.Mesh(g,m);
  object.receiveShadow=true;
  const assigned:number[]=[];
  const level={type:"PropertyNode",name:"Roughness",assign:(v:number)=>assigned.push(v)};
  const radiance={node:{aNode:{node:{type:"PMREMNode"},value:{getTextureLevel:()=>level}}}};
  m.setupEnvironment=()=>({setup:({context}:any)=>context.radiance.addAssign(radiance)});
  r._renderObjects([{object,geometry:g,material:m}],null,{});
  const local=r.library.fromMaterial(m);
  const sink={addAssign:(v:any)=>assert.equal(v,radiance)};
  const context={iblIrradiance:{addAssign:()=>{}},radiance:sink};
  const env=local.setupEnvironment({});
  env.setup({context});
  assert.deepEqual(assigned,[.55]);
  assert.equal(context.radiance,sink);
  let fallback=0;
  level.name="Other";
  m.setupVariants=()=>fallback++;
  env.setup({context});
  assert.equal(fallback,1);
  assert.deepEqual(assigned,[.55]);
});

test("fitted display curve stays monotonic with bounded neutral error and preserves alpha",()=>{
  // Evaluate the same TSL operations for a single channel on the CPU.
  class Scalar {
    value:number;
    constructor(value:number){this.value=value;}
    valueOf(){return this.value;}
    mul(v:any){return new Scalar(this.value*v);}
    div(v:any){return new Scalar(this.value/v);}
    add(v:any){return new Scalar(this.value+Number(v));}
    sub(v:any){return new Scalar(this.value-v);}
    max(v:number){return new Scalar(Math.max(this.value,v));}
    clamp(low=0,high=1){return new Scalar(Math.min(high,Math.max(low,this.value)));}
    toVec4(a:Scalar){return {rgb:this,a};}
  }
  function sample(value:number,alpha=1,exposure=1) {
    const colorNode={rgb:new Scalar(value),a:new Scalar(alpha)};
    return mobileTone({isRenderOutputNode:true,getToneMapping:()=>T.ACESFilmicToneMapping,
      outputColorSpace:T.SRGBColorSpace,premultipliedAlpha:true,colorNode},new Scalar(exposure),alpha===1);
  }
  let previous=0;
  for(let i=0;i<=4096;i++){
    const input=4*(i/4096)**2;
    const x=input/.6;
    const linear=Math.min(1,Math.max(0,(x*(x+.0245786)-.000090537)/(x*(x*.983729+.432951)+.238081)));
    const srgb=linear<=.0031308?12.92*linear:1.055*linear**.41666-.055;
    const value=sample(input).rgb.value;
    assert.ok(value>=previous && value<=1);
    assert.ok(Math.abs(value-srgb)<2/255);
    previous=value;
  }
  const target=sample(.21).rgb.value;
  assert.equal(sample(0,0).rgb.value,0);
  assert.equal(sample(2,0).rgb.value,0);
  assert.equal(sample(.25,.5,.42).a.value,.5);
  assert.ok(Math.abs(sample(.25,.5,.42).rgb.value-target*.5)<1e-12);
});
