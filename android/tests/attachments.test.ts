import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three/webgpu';
import {mrt,output,pass,vec4} from 'three/tsl';
import {colorPlan,withColorOutput} from '../runtime/attachments.ts';
import {composition} from '../runtime/composition.ts';

function rig(){
  const scene=new T.Scene(), camera=new T.PerspectiveCamera();
  const material=new T.MeshBasicNodeMaterial();
  const emission=mrt({emissive:vec4(0,0,0,1)});
  material.mrtNode=emission;
  const item=new T.Mesh(new T.BoxGeometry(),material);
  scene.add(item);
  const view=pass(scene,camera);
  view.setMRT(mrt({output,emissive:vec4(0,0,0,1)}));
  const target={isPostProcessingRenderTarget:true,textures:[{}]};
  const library=Object.create({fromMaterial(m:any){assert.equal(this,library);return m;}});
  const renderer:any={
    library,backend:{isWebGPUBackend:true},toneMappingExposure:1,
    target:null,current:null,getRenderTarget(){return this.target;},getMRT(){return this.current;},
  };
  return {renderer,view,material,emission,target,library,scene,item};
}

test('only a single internal color target can project an emissive override',()=>{
  const {renderer,view,material,emission,target,library}=rig();
  assert.equal(colorPlan(view,renderer),'project');
  const stock=library.fromMaterial;
  assert.throws(()=>withColorOutput(renderer,'project',()=>{
    for(const dst of [null,{}, {textures:[{}]}, {...target,textures:[{},{}]}]){
      renderer.target=dst;
      assert.equal(library.fromMaterial(material),material);
    }
    renderer.target=target;
    renderer.current=view.getMRT();
    assert.equal(library.fromMaterial(material),material);
    renderer.current=null;
    const color=library.fromMaterial(material);
    assert.equal(Object.getPrototypeOf(color),material);
    assert.equal(color.mrtNode,null);
    assert.equal(material.mrtNode,emission);
    assert.equal(color.color,material.color);
    assert.equal(withColorOutput(renderer,'project',()=>library.fromMaterial(material)).mrtNode,null);
    throw Error('draw aborted');
  }),/draw aborted/);
  assert.equal(library.fromMaterial,stock);
  assert.equal(Object.hasOwn(library,'fromMaterial'),false);
  assert.equal(material.mrtNode,emission);
});

test('rechecks visibility and arrays and leaves unsupported attachment semantics intact',()=>{
  const {renderer,view,item,material,scene,library}=rig();
  item.visible=false;
  assert.equal(colorPlan(view,renderer),'direct');
  const other=new T.MeshStandardNodeMaterial();
  const mesh=new T.Mesh(item.geometry,[material,other]);
  scene.add(mesh);
  assert.equal(colorPlan(view,renderer),'project');
  for(const outputNodes of [{output},{selection:vec4(1)},{emissive:vec4(0),velocity:vec4(1)}]){
    other.mrtNode=mrt(outputNodes as any);
    assert.equal(colorPlan(view,renderer),'pipeline');
  }
  scene.remove(mesh);
  item.visible=true;
  renderer.current=view.getMRT();
  assert.equal(colorPlan(view,renderer),'pipeline');
  renderer.current=null;
  material.outputNode=vec4(1);
  assert.equal(colorPlan(view,renderer),'pipeline');
  material.outputNode=null;
  Object.freeze(library);
  assert.equal(colorPlan(view,renderer),'pipeline');
});

test('a quality step preserves local color overrides and resumes projection when safe',()=>{
  const {renderer,view,material,emission,library,target}=rig();
  const policy={directColor:true};
  const graph=composition({preset:'rapid',tune:'handheld',renderPolicy:policy},()=>{});
  const pipeline={
    renderer,isRenderPipeline:true,outputNode:view.getTextureNode('output'),
    render(){return 'full';}
  };
  renderer.render=()=>{
    renderer.target=target;
    try{return library.fromMaterial(material).mrtNode===null?'projected':'unexpected';}
    finally{renderer.target=null;}
  };
  graph(view);graph(pipeline);
  assert.equal(pipeline.render(),'projected');
  material.mrtNode=mrt({output});
  assert.equal(pipeline.render(),'full');
  material.mrtNode=emission;
  assert.equal(pipeline.render(),'projected');
  policy.directColor=false;
  assert.equal(pipeline.render(),'full');
  assert.equal(library.fromMaterial(material),material);
});
