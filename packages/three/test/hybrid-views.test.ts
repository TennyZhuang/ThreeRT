import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { mix, mrt, normalView, output, pass, renderOutput, texture, vec4 } from "three/tsl";
import { HybridViews } from "../src/hybrid-views.ts";

test("a same-frame MSAA change expires only the pass whose live depth view changed",()=>{
  const views = new HybridViews(), scene = new T.Scene(), camera = new T.PerspectiveCamera();
  const first = pass(scene,camera,{samples:4}), second = pass(scene,camera);
  const updateBeforeMap = new WeakMap<object,{frameId:number}>();
  const nodeFrame = {frameId:7,updateBeforeMap};
  const renderer = {getRenderTarget:()=>null,_nodes:{nodeFrame}} as unknown as T.WebGPURenderer;
  const material = new T.NodeMaterial();
  material.fragmentNode = first.getTextureNode("depth").add(second.getTextureNode());
  const quad = new T.QuadMesh(material);
  const repaint = ()=>views.present(renderer,quad,()=>{});
  const wrote = ()=>{
    updateBeforeMap.set(first,{frameId:7});
    updateBeforeMap.set(second,{frameId:7});
    views.scene(first.renderTarget,scene,camera);
    views.scene(second.renderTarget,scene,camera);
  };
  wrote();
  repaint();
  assert.ok(updateBeforeMap.has(first));
  first.renderTarget.samples = 0;
  repaint();
  assert.ok(!updateBeforeMap.has(first));
  assert.ok(updateBeforeMap.has(second));
  assert.equal(nodeFrame.frameId,7);
  wrote();
  first.renderTarget.samples = 1;
  repaint();
  assert.ok(updateBeforeMap.has(first),"zero and one are both single-sample");
  first.renderTarget.samples = 4;
  repaint();
  assert.ok(!updateBeforeMap.has(first));
  wrote();
  nodeFrame.frameId++;
  first.renderTarget.samples = 0;
  repaint();
  assert.ok(updateBeforeMap.has(first),"a normal frame already updates the producer");
});

function composite() {
  const views = new HybridViews();
  const world = new T.Scene(), camera = new T.PerspectiveCamera();
  const overlay = new T.Scene(), lens = new T.PerspectiveCamera();
  const beauty = pass(world,camera);
  beauty.setMRT(mrt({ output, normal:normalView }));
  beauty.setSize(320,200);
  const source = beauty.renderTarget;
  const post = new T.RenderTarget(320,200,{ depthBuffer:false });
  const front = new T.RenderTarget(320,200);
  const a = texture(post.texture), b = texture(front.texture);
  const over = vec4(mix(a.rgb,renderOutput(b).rgb,b.a),1);
  function quad(target:T.RenderTarget|null,node:T.Node,draw = () => {}) {
    const renderer = {
      getDrawingBufferSize:(size:T.Vector2)=>size.set(320,200),
      getRenderTarget:()=>target,
    } as unknown as T.WebGPURenderer;
    const material = new T.NodeMaterial();
    material.fragmentNode = node;
    views.present(renderer,new T.QuadMesh(material),draw);
  }
  const render = () => views.scene(source,world,camera);
  const background = () => quad(post,beauty.getTextureNode(),render);
  const present = (node:T.Node = over) => {
    views.scene(front,overlay,lens);
    quad(null,node);
    return [views.matches(source,world,camera),views.matches(front,overlay,lens)];
  };
  return { views,world,camera,beauty,source,post,front,a,b,quad,render,background,present };
}

test("a presented depthless post chain selects its live MRT scene behind an alpha layer",()=>{
  const { views,world,camera,beauty,source,post,front,a,b,quad,render,background,present } = composite();
  background();
  assert.ok(!views.matches(source,world,camera));
  assert.deepEqual(present(),[true,false]);
  quad(post,beauty.getTextureNode(),()=>assert.ok(render()));
  assert.ok(!views.matches(source,world,new T.Camera()));
  assert.ok(!views.matches(source,new T.Scene(),camera));
  const grade = new T.RenderTarget(320,200,{depthBuffer:false});
  quad(grade,a.mul(.9));
  assert.deepEqual(present(mix(texture(grade.texture),b,b.a)),[true,false]);
  assert.deepEqual(present(),[false,false],"a cached graph must not revive a prior frame");
  for (const target of [source,post,front,grade]) assert.deepEqual(target.texture.userData,{});
});

test("an alpha layer needs its own opacity and explicit choices still take precedence",()=>{
  const { source,post,front,a,b,background,present } = composite();
  for (const blend of [a.add(b),mix(a,b,.5),mix(a,b,a.a),mix(a,b,b.r)]) {
    background();
    assert.deepEqual(present(blend),[false,false]);
  }
  front.texture.userData.threeRTMainView = true;
  background();
  assert.deepEqual(present(),[false,true]);
  front.texture.userData.threeRTMainView = false;
  background();
  assert.deepEqual(present(),[true,false]);
  for (const target of [post,source]) {
    target.texture.userData.threeRTMainView = false;
    background();
    assert.deepEqual(present(),[false,false]);
    delete target.texture.userData.threeRTMainView;
  }
});

test("intermediates require a unique full-size color producer and a successful draw",()=>{
  const { views,world,beauty,source,post,quad,render,background,present } = composite();
  for (const node of [beauty.getTextureNode("normal"),beauty.getPreviousTextureNode(),beauty.getTextureNode("depth")]) {
    quad(post,node,render);
    assert.deepEqual(present(),[false,false]);
  }
  quad(post,beauty.getTextureNode());
  assert.deepEqual(present(),[false,false]);
  const second = pass(world,new T.Camera());
  quad(post,beauty.getTextureNode().add(second.getTextureNode()),render);
  assert.deepEqual(present(),[false,false]);
  background();
  views.scene(source,world,new T.Camera());
  assert.deepEqual(present(),[false,false]);
  for (const target of [source,post]) {
    target.setSize(160,100);
    background();
    assert.deepEqual(present(),[false,false]);
    target.setSize(320,200);
  }
  background();
  assert.throws(()=>quad(post,beauty.getTextureNode(),()=>{throw Error("failed");}),/failed/);
  assert.deepEqual(present(),[false,false]);
  background();
  quad(post,vec4(1));
  assert.deepEqual(present(),[false,false]);
});
