import {entry,policy} from './tuning.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three/webgpu';
import {normalMap,texture,uniform,vec2} from 'three/tsl';
import {SunLight} from 'three/addons/lights/SunLight.js';
import {SkyMesh} from 'three/addons/objects/SkyMesh.js';
import {arenaNormal,installArena,skinVertexProgram} from '../tuning/arena/bull.ts';
import {installLOD} from '../../runtime/lod.ts';
import {rideBudget} from '../tuning/arena/ride-geometry.ts';

const rapid={game:entry('arena'),preset:'rapid',tune:'handheld'};

function skinning(tangent:boolean) {
  const [x,y,z,w]=['x','y','z','w'].map(c=>'skinWeight.'+c+' * nodeUniform1.value[ skinIndex.'+c+' ]');
  const [a,b,c,d]=[x,y,z,w].map(t=>'( ( '+t+' ) * nodeConst0 )');
  const matrix=`( ( object.nodeUniform0 * ( ( ( ${x} + ${y} ) + ${z} ) + ${w} ) ) * object.nodeUniform2 )`;
  const normal=`mat3x3<f32>( ${matrix}[ 0 ].xyz, ${matrix}[ 1 ].xyz, ${matrix}[ 2 ].xyz )`;
  return `@vertex fn main() {
    let nodeConst0 = ( object.nodeUniform2 * vec4<f32>( positionLocal, 1.0 ) );
    positionLocal = ( object.nodeUniform0 * ( ( ( ${a} + ${b} ) + ${c} ) + ${d} ) ).xyz;
    normalLocal = normal;
    ${tangent?'let nodeConst1 = '+normal:'normalLocal = ( '+normal+' * normalLocal )'};
  }`;
}

test('only the r187 bind-space graph shares bone loads and shader cache keys survive compilation',()=>{
  for (const tangent of [true,false]) {
    const code=skinning(tangent);
    assert.equal(code.match(/skinIndex\./g)?.length,16);
    const combined=skinVertexProgram(code);
    assert.equal(combined.match(/skinIndex\./g)?.length,4);
    for (const axis of "xyzw") assert.ok(combined.includes('skinWeight.'+axis+' * nodeUniform1.value[ skinIndex.'+axis+' ]'));
    assert.ok(combined.includes('object.nodeUniform0 * ( trtSkin * nodeConst0 )'));
    assert.equal(skinVertexProgram(combined),combined);
    for (const changed of [
      code.replace('@vertex','@fragment'),code.replace('skinIndex.x','skinIndex.y'),
      code.replace('normalLocal = normal;', 'normalLocal = normal; skinWeight.x = 0.0;'),
      code.replace('positionLocal, 1.0', 'positionLocal, 0.0'),
    ]) assert.equal(skinVertexProgram(changed),changed);
    let throws=false;
    const backend={isWebGPUBackend:true,createProgram(p:any){
      if (throws) throw Error('compile');
      return p.code;
    }};
    installArena({backend});
    const program={stage:'vertex',code};
    assert.equal(backend.createProgram(program),combined);
    assert.equal(program.code,code);
    throws=true;
    assert.throws(()=>backend.createProgram(program),/compile/);
    assert.equal(program.code,code);
  }
});

test('only the normal opaque display pass moves arena backgrounds behind the rider',()=>{
  const sky=new SkyMesh(), ground=new T.Mesh(new T.PlaneGeometry(48,34),new T.MeshPhysicalNodeMaterial());
  ground.material.normalNode=normalMap(texture(new T.Texture()).xyz);
  (ground.material.normalNode as any).normalMapType=T.ObjectSpaceNormalMap;
  const horizon=new T.Mesh(new T.PlaneGeometry(700,700),new T.MeshStandardNodeMaterial());
  const a=new T.Mesh(), b=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial());
  const head=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({colorWrite:false,depthWrite:false}));
  const items=[a,sky,head,horizon,ground,b].map(object=>({object,material:object.material,geometry:object.geometry}));
  const scene=new T.Scene(), camera=new T.PerspectiveCamera();
  let target:any=null, fail=false;
  const renderer:any={backend:{isWebGPUBackend:true}, sortObjects:true, getRenderTarget:()=>target,
    _renderObjects(list:any[]) {
      if(fail)throw Error("device");
      return list.map(i=>i.object);
    }};
  installArena(renderer);
  const draw=()=>renderer._renderObjects(items,camera,scene);
  const same=(objects:any[],expected:any[])=>{
    assert.equal(objects.length,expected.length);
    objects.forEach((o,i)=>assert.equal(o,expected[i]));
  };
  const ordered=[a,head,b,ground,horizon,sky], original=[a,sky,head,horizon,ground,b];
  same(draw(),ordered);
  same(items.map(i=>i.object),original);
  target={};
  same(draw(),original);
  target=null;
  b.material.transparent=true;
  same(draw(),original);
  b.material.transparent=false;
  fail=true;
  assert.throws(draw,/device/);
  fail=false;
  same(draw(),ordered);
  sky.onBeforeRender=()=>{};
  same(draw(),original);
});

function fixture(boot=rapid) {
  const sampler=(b:any)=>{
    if(b.throw)throw Error('sample');
    return b.texture.anisotropy;
  };
  const textureUtils={updateSampler:sampler};
  const renderer={
    backend:{isWebGPUBackend:true,textureUtils},
    render:(scene:any,camera:any)=>camera,
    compileAsync:async(scene:any,camera:any)=>scene,
    _renderObjects:()=>{},
  };
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(60,16/9,.05,900);
  const sun=new SunLight();
  sun.castShadow=true;
  sun.shadow.camera.far=300;
  scene.add(sun);
  policy(boot).beforeDisplay?.(renderer,boot);
  return {renderer,scene,sun,camera,textureUtils};
}

test('rapid compiles and draws only the near sun cascade with a full tile',async()=>{
  const {renderer,scene,sun,camera}=fixture();
  const shadow=sun.shadow;
  shadow.mapSize.set(512,512);
  const expected=shadow.getCamera(0);
  assert.equal(await renderer.compileAsync(scene,camera),scene);
  assert.equal(renderer.render(scene,camera),camera);
  assert.equal(shadow.getViewportCount(),1);
  assert.deepEqual(shadow.getFrameExtents().toArray(),[1,1]);
  assert.equal(shadow.getCamera(0),expected);
  shadow.updateMatrices(sun,camera);
  const cascade=shadow as typeof shadow & {_cascadeData:T.Vector4[]};
  assert.ok(cascade._cascadeData[0].z>69);
  assert.ok(shadow.getMatrix(0).elements.every(Number.isFinite));
  for(const setup of [{...rapid,tune:'stock'},{...rapid,preset:'mobile'},{...rapid,game:entry('derby')}]){
    const f=fixture(setup);
    f.renderer.render(f.scene,f.camera);
    assert.equal(f.sun.shadow.getViewportCount(),2);
    assert.deepEqual(f.sun.shadow.getFrameExtents().toArray(),[2,1]);
  }
  const f=fixture();
  f.sun.shadow.camera.far=30;
  f.renderer.render(f.scene,f.camera);
  assert.equal(f.sun.shadow.getViewportCount(),2);
});

test('the arena filters 16x trilinear maps at 4x and restores the guest texture even on error',()=>{
  const {textureUtils}=fixture();
  const t=new T.Texture();
  t.anisotropy=16;
  assert.equal(textureUtils.updateSampler({texture:t}),4);
  assert.equal(t.anisotropy,16);
  assert.throws(()=>textureUtils.updateSampler({texture:t,throw:true}),/sample/);
  assert.equal(t.anisotropy,16);
  t.minFilter=T.NearestFilter;
  assert.equal(textureUtils.updateSampler({texture:t}),16);
  t.minFilter=T.LinearMipmapLinearFilter;
  t.anisotropy=8;
  assert.equal(textureUtils.updateSampler({texture:t}),8);
});

test('constant tangent axes keep the TSL texture and live scale, with no change to other planes',()=>{
  const s=uniform(1.7);
  const source=normalMap(texture(new T.Texture()).xyz,vec2(s,s));
  const m=new T.MeshPhysicalNodeMaterial();
  m.normalNode=source;
  const g=new T.PlaneGeometry(48,34);
  arenaNormal(m,new T.PlaneGeometry(47,34));
  assert.equal(m.normalNode,source);
  const dirty=new T.PlaneGeometry(48,34);
  dirty.attributes.uv.needsUpdate=true;
  arenaNormal(m,dirty);
  assert.equal(m.normalNode,source);
  arenaNormal(m,g);
  const adjusted:any=m.normalNode;
  assert.equal(adjusted.normalMapType,T.ObjectSpaceNormalMap);
  assert.equal(adjusted.node,source.node);
  const [x,y]=adjusted.scaleNode.nodes;
  assert.equal(x.aNode,s);
  assert.equal(x.bNode.value,34/48);
  assert.equal(y,s);
  s.value=.25;
  assert.equal(x.aNode.value,.25);
  assert.equal(source.normalMapType,T.TangentSpaceNormalMap);
  assert.equal(g.attributes.tangent,undefined);
});

test('only the verified arena color map uses 2x and the normal map retains 4x',()=>{
  const {renderer,textureUtils}=fixture();
  const color=new T.Texture(),normal=new T.Texture();
  color.anisotropy=normal.anisotropy=16;
  const s=uniform(1), m=new T.MeshPhysicalNodeMaterial();
  m.normalNode=normalMap(texture(normal).xyz,vec2(s,s));
  m.colorNode=texture(color).rgb.mul(.8).mul(.7);
  arenaNormal(m,new T.PlaneGeometry(48,34),renderer);
  assert.equal(textureUtils.updateSampler({texture:color}),2);
  assert.equal(textureUtils.updateSampler({texture:normal}),4);
  assert.equal(color.anisotropy,16);
  assert.equal(normal.anisotropy,16);
  assert.equal(fixture().textureUtils.updateSampler({texture:color}),4);
});

test('only the rapid ride uses the lower skin budget, always preserving the source mesh',async()=>{
  const g=new T.SphereGeometry(1,128,80);
  const n=g.attributes.position.count;
  const w=new T.Float32BufferAttribute(new Float32Array(n*4),4);
  for(let i=0;i<n;i++)w.setX(i,1);
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Uint16Array(n*4),4));
  g.setAttribute('skinWeight',w);
  const source=g.index!.array.slice();
  const object=new T.SkinnedMesh(g);
  const ro={geometry:g,object,material:object.material};
  async function count(boot:typeof rapid) {
    const manager={getIndex:(_:any)=>g.index!,attributes:{delete:()=>{}}};
    const renderer={init:async()=>{},_geometries:manager};
    policy(boot);
    installLOD(renderer,boot);
    await renderer.init();
    const index=manager.getIndex(ro);
    assert.equal(index,manager.getIndex(ro));
    return index.count;
  }
  const moderate=await count(rapid);
  const original=await count({...rapid,preset:'mobile'});
  assert.ok(moderate<original*.8);
  assert.equal(await count({...rapid,game:entry('derby')}),original);
  assert.equal(await count({...rapid,tune:'stock'}),original);
  assert.deepEqual(g.index!.array,source);
  const stand=new T.Mesh(new T.PlaneGeometry(1,1,86,56));
  stand.name='bleachers';
  assert.equal(rideBudget(stand,stand.geometry)?.permissive,true);
  stand.name='unrelated';
  assert.equal(rideBudget(stand,stand.geometry),undefined);
  g.dispose();
});
