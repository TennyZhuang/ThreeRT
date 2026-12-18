import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { enableHybridRayTracing, type RayTracingOptions } from '../../packages/three/src/hybrid.ts';

// The three.js a native client gives a project that asks for hybrid ray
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
  // Match the desktop entry. The player can disable ray tracing between
  // draws, so ask the live handle before enabling extra shadow casters.
  getHybridShadowLimit(){return this.rayTracing?.shadowLimit??0;}
  resetHybridHistory(){this.rayTracing?.resetHistory();}
  get hybridStats(){return this.rayTracing?.stats;}
  constructor(parameters:any={}){
    const {forceWebGL:_,...settings}=parameters;
    super({...settings,canvas:settings.canvas??host.__threertGpuCanvas});
    // The window's pixels, as a browser page that sets no pixel ratio would not get:
    // the stage is 960×540 logical pixels, the drawable up to the client's resolution.
    this.setPixelRatio(host.devicePixelRatio||1);
    try{this.rayTracing=enableHybridRayTracing(this,options);}
    catch(error){console.warn('Hybrid ray tracing is off: '+String(error));}
    host.__threeRTHybrid=this.rayTracing;
    if(diagnostic&&!host.__hybridReport)host.__hybridReport=setInterval(report,2000);
  }
}
// With the shell's diagnostic switch (THREERT_DIAGNOSTIC=1): whether the main view is ray traced, and if not why
// (stats.rasterReason), every two seconds in the client's log.
function report(){
  const rt=host.__threeRTHybrid;
  const s=rt?.stats;
  host.__androidPost?.(JSON.stringify({type:'diagnostic',hybrid:rt?{available:rt.available,enabled:rt.enabled,active:s?.active,
    rasterReason:s?.rasterReason,size:`${s?.renderWidth}x${s?.renderHeight}`,denoiser:s?.denoiser,upscaler:s?.upscaler,
    instances:s?.instances,skippedMeshes:s?.skippedMeshes,lights:s?.lights}:'not installed'}));
}
host.THREE={...THREE,WebGPURenderer};
host.TSL=TSL;
