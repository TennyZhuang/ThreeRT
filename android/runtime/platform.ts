import {installRuntime,installThreeRTCapabilities} from '../../runtime/js/index.ts';
import {installWebGPU} from '../../webgpu/js/webgpu.ts';
import {installRaster} from '../../raster/js/index.ts';

installRuntime();
installWebGPU();
const rt=installThreeRTCapabilities();
rt.setPlatform('android');
rt.setComputeCapabilities({backend:'webgpu-compute',workers:1});
const g=globalThis as any;
g.__threeRTRaster=(renderer:any,quality?:'standard'|'performance')=>{
  const b=g.__boot;
  if(b.tune==='stock'||b.tune==='bridge')return renderer;
  const report=b.diagnostic?(s:any)=>g.__androidPost?.(JSON.stringify({type:'diagnostic',...s})):undefined;
  // Only the migrated untextured scene currently benefits from the stock
  // mobile program. Complex titles keep their own TSL graphs.
  const fast=b.game?.trial==='snowball'&&b.preset==='rapid';
  return installRaster(renderer,{quality:quality??(fast?'performance':'standard'),report});
};
rt.registerRenderer({
  descriptor:{
    id:'raster',paradigm:'raster',priority:80,installed:true,
    features:['tsl','compute','custom-postfx','native-scene'],
    label:'ThreeRT Raster'
  },
  create(options?:Record<string,unknown>){
    if(!g.THREE)throw Error('A Three.js scene is required');
    return new g.THREE.ThreeRTRenderer({canvas:g.__threertGpuCanvas,...options});
  }
});
