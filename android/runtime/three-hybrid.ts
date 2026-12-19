import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { createExposureMeter, createMotionResolve, enableHybridRayTracing, type RayTracingOptions } from '../../packages/three/src/hybrid.ts';

// The three.js a desktop client gives a project that asks for hybrid ray
// tracing (threert.json "renderer": "hybrid"). It is three.js r187's own
// WebGPURenderer with ThreeRT's ray-traced lighting enabled on it
// (webgpu/HYBRID.md): three.js still draws the picture; the GPU's ray queries
// supply shadows, ambient occlusion, indirect light and reflections. Without
// ray queries the extension stands aside and the renderer draws raster.
const host=globalThis as any;
const options:RayTracingOptions={quality:'balanced',effects:'world',raySampling:'sobol',denoiser:'temporal',
  ...(host.__boot?.game?.hybrid??{})};
// Read now: player.js deletes __boot before the game makes its renderer.
const diagnostic=!!host.__boot?.diagnostic;
class WebGPURenderer extends THREE.WebGPURenderer {
  rayTracing:ReturnType<typeof enableHybridRayTracing>|undefined;
  readonly createExposureMeter=createExposureMeter;
  readonly createMotionResolve=createMotionResolve;
  get rayTracingEnabled(){return this.rayTracing?.enabled??false;}
  getHybridStats(){return this.rayTracing?.stats??null;}
  setIndirectDiffuseVisible(visible:boolean){this.rayTracing?.setIndirectDiffuseVisible(visible);}
  setIndirectSpecularVisible(visible:boolean){this.rayTracing?.setIndirectSpecularVisible(visible);}
  constructor(parameters:any={}){
    const {forceWebGL:_,...settings}=parameters;
    super({...settings,canvas:settings.canvas??host.__threertGpuCanvas});
    // The window's pixels, as a browser page that sets no pixel ratio would not get:
    // the stage is 960×540 logical pixels, the drawable up to the client's resolution.
    this.setPixelRatio(host.devicePixelRatio||1);
    try{this.rayTracing=enableHybridRayTracing(this,options);}
    catch(error){host.__hybridError=String(error);console.warn('Hybrid ray tracing is off: '+String(error));}
    host.__threeRTHybrid=this.rayTracing;
  }
}
// With the shell's diagnostic switch (THREERT_DIAGNOSTIC=1, or Diagnostics in the iPhone app's settings): the GPU,
// whether the device opened with ray queries, and whether the main view is ray traced and if not why
// (stats.rasterReason), every two seconds. From the start, so a page that never makes our renderer says so too.
if(diagnostic)setInterval(report,2000);
function report(){
  const gpu=host.__native?.gpu;
  let device='';
  try{device=JSON.parse(gpu?.info?.()??'null')?.info?.device??'';}catch{}
  const rt=host.__threeRTHybrid;
  let hybrid:any=rt?{}:(host.__hybridError?{error:host.__hybridError}:'no hybrid renderer yet');
  if(rt){
    try{
      const s=rt.stats;
      hybrid={available:rt.available,enabled:rt.enabled,active:s?.active,rasterReason:s?.rasterReason,
        size:`${s?.renderWidth}x${s?.renderHeight}`,denoiser:s?.denoiser,upscaler:s?.upscaler,
        instances:s?.instances,skippedMeshes:s?.skippedMeshes,lights:s?.lights};
    }catch(error){hybrid={error:String(error)};}
  }
  host.__androidPost?.(JSON.stringify({type:'diagnostic',gpu:device,rayQueries:typeof gpu?.createRayScene==='function',hybrid}));
}
host.THREE={...THREE,WebGPURenderer};
host.TSL=TSL;
