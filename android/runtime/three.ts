import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

// The r187 WebGPU frontend supplies Three's TSL compiler, render target and
// extension APIs. Android installs native scene projection and GPU programs
// at construction, including when a project uses Three's familiar spelling.
const host=globalThis as any;
if(host.__threeRTRaster){
  class ThreeRTRenderer extends THREE.WebGPURenderer {
    constructor(options:any={}){
      const {context,getFallback,forceWebGL,quality,...settings}=options;
      super({...settings,canvas:settings.canvas??host.__threertGpuCanvas});
      host.__threeRTRaster(this,quality);
    }
  }
  host.THREE={...THREE,WebGPURenderer:ThreeRTRenderer,ThreeRTRenderer};
}else host.THREE=THREE; // Browser reference and offline material tests.
host.TSL=TSL;
