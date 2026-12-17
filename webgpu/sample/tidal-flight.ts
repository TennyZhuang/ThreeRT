// Tidal Flight. Standard Three.js entry, also used to review motion in the hybrid host.
import * as T from "three/webgpu";
import { pass, uv, vec4 } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { tidalSchool } from "./tidal-school.ts";

const r=new T.WebGPURenderer({antialias:false});
document.body.appendChild(r.domElement);
await r.init();
r.toneMapping=T.ACESFilmicToneMapping;
r.toneMappingExposure=1.04;
const {scene,camera,animate,resize,setCount}=tidalSchool(10);
// Leave space for the rim of the gate and for the foreground reflection.
camera.zoom=.85;
const view=pass(scene,camera), hdr=view.getTextureNode();
const glow=bloom(hdr,.31,.48,.92);
const falloff=uv().sub(.5).length().pow(2).mul(.74).oneMinus();
const pipeline=new T.RenderPipeline(r,vec4(hdr.rgb.add(glow.rgb).mul(falloff),1));
let frame=0,paused=false,orbit=0,pulse=-200;
function dimensions(){
  r.setSize(innerWidth,innerHeight);
  resize(innerWidth/innerHeight);
}
dimensions();
window.addEventListener("resize",dimensions);
window.addEventListener("keydown",e=>{
  if(e.code==="ArrowRight")orbit=Math.min(7,orbit+.22);
  if(e.code==="ArrowLeft")orbit=Math.max(-7,orbit-.22);
  if(e.repeat)return;
  if(e.code==="Digit1")setCount(10);
  if(e.code==="Digit2")setCount(50);
  if(e.code==="Digit3")setCount(100);
  if(e.code==="KeyP")paused=!paused;
  if(e.code==="Space"){pulse=frame;paused=false}
  if(e.code==="KeyR"){frame=0;orbit=0;pulse=-200;paused=false;setCount(10)}
});
animate(0);
await view.compileAsync(r);
await r.setAnimationLoop(()=>{
  animate(frame/60,1+.8*Math.exp(-((frame-pulse-21)**2)/400),orbit);
  pipeline.render();
  if(!paused)frame++;
});
