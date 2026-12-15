import {installLighting,reduceDynamicMips} from './lighting.ts';
import {composition,reduceFur} from './composition.ts';
import {installRaycast} from './raycast.ts';
import {installTransforms} from './transforms.ts';
import {installVisualLod} from './pose.ts';
import {prepareMaterials,materialStats} from './materials.ts';
import {installUniformUploads} from './uniforms.ts';
import {configureDisplay} from './display.ts';
import {observeCompilation,observeWork} from './compile-profile.ts';
declare const __DEVELOPMENT__:boolean;
const host=globalThis as any;

type Notify=(msg:Record<string,unknown>)=>void;

// The migration plan awaits this method only in already asynchronous contexts.
// Read the GPU's tightly packed top-down rows into a GL-style bottom-up buffer.
export async function readTargetPixels(
  this:any, target:any, x:number, y:number, width:number, height:number,
  output:any, face=0, textureIndex=0,
) {
  if (!width || !height) return;
  if (width < 0 || height < 0 || x < 0 || y < 0 ||
      x + width > target.width || y + height > target.height) throw Error("Readback outside render target");
  const selected = this.getRenderTarget() === target;
  const currentFace = this.getActiveCubeFace();
  const level = this.getActiveMipmapLevel();
  // Avoid leaving a thumbnail target selected during asynchronous GPU mapping.
  if (selected) this.setRenderTarget(null);
  try {
    if (!this.hasInitialized()) await this.init();
    const data = await this.readRenderTargetPixelsAsync(target, x, target.height - y - height,
      width, height, textureIndex, face);
    const stride = data.length / height;
    if (!Number.isInteger(stride) || output.length < data.length) throw Error("Invalid readback size");
    for (let row = 0; row < height; row++) {
      const src = (height - 1 - row) * stride;
      output.set(data.subarray(src, src + stride), row * stride);
    }
  } finally {
    if (selected && this.getRenderTarget() === null) this.setRenderTarget(target, currentFace, level);
  }
}

export function installRenderer(post:Notify=(m)=>host.__androidPost?.(JSON.stringify(m))) {
  const configured=new WeakSet<object>();
  function configure(renderer:any){
    if(configured.has(renderer))return renderer;
    if(!renderer.backend?.isWebGPUBackend)throw Error('ThreeRT requires a WebGPU backend');
    renderer._getFallback=null;
    host.__threeRTRaster?.(renderer);
    configureDisplay(renderer);
    if(typeof __DEVELOPMENT__!=='undefined'&&__DEVELOPMENT__){
      observeCompilation(renderer,host.__boot);
      observeWork(renderer,host.__boot);
    }
    installUniformUploads(renderer,host.__boot);
    if(host.__boot){reduceFur(renderer,host.__boot);reduceDynamicMips(renderer,host.__boot);}
    configured.add(renderer);
    let w=0,h=0;
    // A full-screen pass can use the base Camera with an identity projection.
    // Both compileAsync and render call _updateCamera in r187.
    const updateCamera=renderer._updateCamera;
    renderer._updateCamera=function(camera:any,useXR:boolean){
      if(camera?.isCamera&&!camera.updateProjectionMatrix)camera.coordinateSystem=this.coordinateSystem;
      return updateCamera.call(this,camera,useXR);
    };
    const render=renderer.render;
    renderer.render=function(scene:any,camera:any){
      const canvas=this.domElement;
      if(w!==canvas.width||h!==canvas.height){
        w=canvas.width; h=canvas.height;
        post({type:'backing',width:w,height:h});
      }
      return render.call(this,scene,camera);
    };
    return renderer;
  }

  // Imported r187 scenes can still be synchronous. Initialize once at construction,
  // preserve pre-init passes and their targets, then use the ordinary synchronous renderer.
  function create(options:any={}){
    const T=host.THREE;
    installTransforms(T?.Object3D?.prototype,host.__boot);
    const {context,forceWebGL,getFallback,...rest}=options;
    const r=configure(new T.WebGPURenderer({...rest,canvas:rest.canvas??document.createElement('canvas')}));
    prepareMaterials(r,null);
    r.readRenderTargetPixels=readTargetPixels;
    r.capabilities={
      getMaxAnisotropy:()=>r._initialized?r.getMaxAnisotropy():1,
      getMaxPrecision:()=> 'highp',
      precision:'highp',maxTextureSize:8192,maxTextures:16
    };
    const draw=r.render;
    const startup:Array<[any,any,any,number,number]>=[];
    let ready=false;
    r.render=function(scene:any,camera:any){
      if(!ready){
        if(startup.length>64)throw Error('Too many pre-init passes');
        startup.push([scene,camera,r.getRenderTarget(),r.getActiveCubeFace(),r.getActiveMipmapLevel()]);
        return;
      }
      return draw.call(r,scene,camera);
    };
    r.init().then(()=>{
      preserveBackground(r);
      ready=true;r.render=draw;
      if(!startup.length)return;
      const saved=r.getRenderTarget(),face=r.getActiveCubeFace(),level=r.getActiveMipmapLevel();
      for(const [scene,camera,target,f,l] of startup){
        r.setRenderTarget(target,f,l);
        draw.call(r,scene,camera);
      }
      r.setRenderTarget(saved,face,level);
      startup.length=0;
    }).catch((e:any)=>{console.error(String(e),e?.stack);post({type:'error',message:String(e)});});
    if(host.__boot?.benchmark){
      let last='';
      const timer=setInterval(()=>{
        const stat=materialStats(r);
        const key=JSON.stringify(stat);
        if(stat&&key!==last){last=key;post({type:'materials',...stat});}
      },1000);
      const dispose=r.dispose.bind(r);
      r.dispose=()=>{clearInterval(timer);dispose();};
    }
    return r;
  }
  host.__threeRTPrewarm=(work:()=>void,delay:number)=>{
    if(host.__boot?.tune==='stock')return setTimeout(work,delay);
    if(host.__boot?.diagnostic)post({type:'diagnostic',speculativePrewarm:'on demand'});
  };
  installVisualLod(host.__boot);
  host.__threeRTShade=installLighting(host.__boot);
  host.__threeRTGraph=composition(host.__boot,post);
  host.__threeRTMesh=(Mesh:any)=>{installRaycast({Mesh},host.__boot);return Mesh;};
  host.__threeRTConfigure=configure;
  host.__threeRTCreateRenderer=create;
}

// r187 GL excluded display-referred sRGB skies from tone mapping. WebGPU applies
// ACES to the composed image. Undo that curve in the existing background shader
// only, without another texture, pass, canvas readback or mutation of scene data.
function preserveBackground(renderer: any) {
  const { THREE, TSL: T } = host;
  const manager = renderer._nodes;
  if (!manager?.getBackgroundNode) return;
  const original = manager.getBackgroundNode;
  const cache = new WeakMap<object, any>();
  manager.getBackgroundNode = function (scene: any) {
    const sky = original.call(this, scene);
    if (!sky || scene.backgroundNode || scene.background?.colorSpace !== THREE.SRGBColorSpace ||
        scene.backgroundIntensity !== 1 || renderer.toneMapping !== THREE.ACESFilmicToneMapping ||
        !renderer.getRenderTarget()?.isPostProcessingRenderTarget) return sky;
    const previous = cache.get(sky);
    if (previous) return previous;
    // Inverse of Three's ACES input/output transforms and the positive root
    // of the RRT/ODT rational fit (three/src/nodes/display/ToneMappingFunctions.js).
    const fromOutput = T.mat3(new THREE.Matrix3().set(
      1.60475, -.53108, -.07367, -.10208, 1.10813, -.00605, -.00327, -.07276, 1.07602
    ).invert());
    const toInput = T.mat3(new THREE.Matrix3().set(
      .59719, .35458, .04823, .076, .90834, .01566, .0284, .13383, .83777
    ).invert());
    const y = fromOutput.mul(sky.rgb).saturate();
    const a = y.mul(.983729).oneMinus();
    const b = y.mul(.432951).sub(.0245786);
    const c = y.mul(.238081).add(.000090537);
    const x = b.add(b.mul(b).add(a.mul(c).mul(4)).sqrt()).div(a.mul(2));
    const result = T.vec4(toInput.mul(x).mul(T.float(.6).div(T.toneMappingExposure.max(.0001))), sky.a);
    cache.set(sky, result);
    return result;
  };
}
