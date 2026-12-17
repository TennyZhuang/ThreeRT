import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { enableHybridRayTracing, type RayTracingOptions } from '../../packages/three/src/hybrid.ts';

// The three.js a desktop client gives a project that asks for hybrid ray
// tracing (threert.json "renderer": "hybrid"). It is three.js r187's own
// WebGPURenderer with ThreeRT's ray-traced lighting enabled on it
// (webgpu/HYBRID.md): three.js still draws the picture; the GPU's ray queries
// supply shadows, ambient occlusion, indirect light and reflections. Without
// ray queries the extension stands aside and the renderer draws raster.
const host=globalThis as any;
const options:RayTracingOptions={quality:'balanced',effects:'world',raySampling:'sobol',denoiser:'temporal',
  ...(host.__boot?.game?.hybrid??{})};
class WebGPURenderer extends THREE.WebGPURenderer {
  rayTracing:ReturnType<typeof enableHybridRayTracing>|undefined;
  constructor(parameters:any={}){
    const {forceWebGL:_,...settings}=parameters;
    super({...settings,canvas:settings.canvas??host.__threertGpuCanvas});
    // The window's pixels, as a browser page that sets no pixel ratio would not get:
    // the stage is 960×540 logical pixels, the drawable up to the client's resolution.
    this.setPixelRatio(host.devicePixelRatio||1);
    try{this.rayTracing=enableHybridRayTracing(this,options);}
    catch(error){console.warn('Hybrid ray tracing is off: '+String(error));}
    host.__threeRTHybrid=this.rayTracing;
  }
}
host.THREE={...THREE,WebGPURenderer};
host.TSL=TSL;
