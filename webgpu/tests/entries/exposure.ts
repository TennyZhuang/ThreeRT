// Test the camera response in isolation. A constant linear image moves
// three stops down, freezes, then returns to the original illumination.
import * as T from "three/webgpu";
import { texture, vec4 } from "three/tsl";
import type {createExposureMeter} from "@threert/three/hybrid";
declare const __native:{sys:{shot(path:string):void}};

const renderer=new T.WebGPURenderer({antialias:false}) as T.WebGPURenderer & {
  createExposureMeter: typeof createExposureMeter;
};
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth,innerHeight);
renderer.outputColorSpace=T.SRGBColorSpace;
renderer.toneMapping=T.NoToneMapping;
const data=new Uint8Array(64*36*4).fill(64);
const image=new T.DataTexture(data,64,36);
image.needsUpdate=true;
const source=texture(image);
const meter=renderer.createExposureMeter(source,{middleGrey:64/255,minimum:.25,maximum:4,brighten:.5,dim:.25});
// Display the exposure as a scaled gain. Recover it from sRGB
// during verification so the test can check the exact half-life.
const local=meter.localGain({strength:.5,shadows:.875,highlights:.625});
const pipeline=new T.RenderPipeline(renderer,vec4(meter.gain.mul(.2),source.r,local.mul(.125),1));
const options=(globalThis as typeof globalThis & {exposureTest?:string}).exposureTest;
let frame=0;
await renderer.setAnimationLoop(()=>{
  const sequence=[64,8,8,8,64,64,1,255,64,64];
  data.fill(sequence[frame%sequence.length]);
  if(frame===9) data.fill(255,0,4);
  if(frame===10||frame===11) {
    for(let i=0;i<data.length;i+=4){
      const left=(i/4)%64<32;
      data.fill(left===(frame===10)?16:255,i,i+4);
    }
    meter.reset();
  }
  image.needsUpdate=true;
  meter.advance([.1,.5,0,.5,.25,.25,0,0,0,1][frame%sequence.length]);
  if(frame%sequence.length>=6 && frame%sequence.length<9)meter.reset();
  pipeline.render();
  if(options)__native.sys.shot(options+"/"+frame+".png");
  frame++;
});
