// Unmodified public Three.js APIs. The normal attachment fills the right
// half, with a mirror of a screen-external object in the beauty attachment.
import * as T from "three/webgpu";
import { mrt, normalView, output, pass, screenUV, vec4 } from "three/tsl";

const renderer=new T.WebGPURenderer({antialias:false});
if (renderer.compile !== renderer.compileAsync || renderer.compile.length !== 2) throw Error("compile signature");
renderer.setSize(innerWidth,innerHeight,false);
await renderer.init();
const camera=new T.OrthographicCamera(-3.2,3.2,2,-2,.1,20);
camera.position.z=2;
const scene=new T.Scene();
scene.background=new T.Color(0x080a1a);
const mirror=new T.Mesh(new T.PlaneGeometry(10,5),
  new T.MeshStandardNodeMaterial({metalness:1,roughness:.03}));
const panel=new T.Mesh(new T.PlaneGeometry(2,2.6),
  new T.MeshBasicNodeMaterial({side:T.DoubleSide,color:0xff368a}));
panel.position.set(-1.6,0,4);
scene.add(mirror,panel);
const beauty=pass(scene,camera);
beauty.setMRT(mrt({output,normal:normalView}));
const normal=beauty.getTextureNode("normal");
const final=screenUV.x.lessThan(.5).select(beauty.getTextureNode(),vec4(normal.xyz.mul(.5).add(.5),1));
const pipeline=new T.RenderPipeline(renderer,final);
await beauty.compileAsync(renderer);
// A real application can skip animation callbacks while loading assets
// and draw intermittently afterwards. Only actual canvas images count.
let ticks=0;
await renderer.setAnimationLoop(()=>{
  ++ticks;
  if (ticks<=8 || (ticks-9)%3) return;
  pipeline.render();
  if (ticks===12) console.log("two presentations in 12 callbacks");
});
