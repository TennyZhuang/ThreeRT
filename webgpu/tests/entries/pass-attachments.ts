// Inspect a reconstructed HDR attachment, a data mask and hardware depth
// through the application's own postprocessing graph.
import * as T from "three/webgpu";
import { mrt, output, pass, screenUV, vec4 } from "three/tsl";

const renderer = new T.WebGPURenderer({antialias:false});
renderer.setSize(innerWidth,innerHeight,false);
await renderer.init();
const camera = new T.PerspectiveCamera(60, innerWidth/innerHeight, 1, 10);
camera.position.z = 2;
const scene = new T.Scene();
// Keep a strip of untracked sky above the geometry for the jitter regression.
scene.background = new T.Color(0x00ff00);
const plane = new T.Mesh(new T.PlaneGeometry(20,1.8),new T.MeshStandardMaterial({
  color:0, emissive:0xff0000,
}));
plane.castShadow = plane.receiveShadow = true;
scene.add(plane,new T.DirectionalLight());
const view = pass(scene,camera);
view.setMRT(mrt({output, mask:vec4(0,screenUV.y.lessThan(0.5).select(1,0),0,1)}));
const depth = view.getTextureNode("depth").x;
const mask = view.getTextureNode("mask");
const valid = depth.greaterThan(0.54).and(depth.lessThan(0.57));
const result = screenUV.x.lessThan(1/3).select(view.getTextureNode(),
  screenUV.x.lessThan(2/3).select(mask,vec4(0,0,valid.select(1,0),1)));
const pipeline = new T.RenderPipeline(renderer,result);
await renderer.setAnimationLoop(() => pipeline.render());
