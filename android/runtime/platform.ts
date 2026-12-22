import {sessionBoot} from './launch.ts';
import {initialRasterQuality} from './policy.ts';
import {installForward} from '../../raster/js/forward.ts';
import {hudUpdater} from './handheld.ts';
import {installRuntime,installThreeRTCapabilities} from '../../runtime/js/index.ts';
import {installWebGPU} from '../../webgpu/js/webgpu.ts';
import {supportsRayQueries} from '../../webgpu/js/admission.ts';
import {installRaster} from '../../raster/js/index.ts';

installRuntime();
installWebGPU();
const rt=installThreeRTCapabilities();
const desktop=sessionBoot?.desktop;
rt.setPlatform(desktop==='macos'||desktop==='windows' ? desktop : sessionBoot?.platform==='ios' ? 'ios' : 'android');
rt.extensions.register({id:'handheld',slot:'custom',hooks:{hudUpdater}});
const g=globalThis as any;
if(g.__native?.gpu)rt.setComputeCapabilities({backend:'webgpu-compute',workers:1});
g.__threeRTAttributeBudget=(renderer:any,attributeBudget:(s:any,c:any)=>boolean)=>{
  const report=sessionBoot.diagnostic?(s:any)=>g.__androidPost?.(JSON.stringify({type:'diagnostic',...s})):undefined;
  installForward(renderer,{preset:'rapid',attributeBudget,report});
};
g.__threeRTRaster=(renderer:any,quality?:'standard'|'performance')=>{
  const b=sessionBoot;
  if(b.tune==='stock'||b.tune==='bridge')return renderer;
  const report=b.diagnostic?(s:any)=>g.__androidPost?.(JSON.stringify({type:'diagnostic',...s})):undefined;
  return installRaster(renderer,{quality:initialRasterQuality(b,quality),report});
};
// Clients send the person's ray tracing choice only to hybrid projects, whose
// renderer runs the traced pass (three-hybrid.ts). Everything else draws raster.
const rays=sessionBoot?.rayTracing===true&&supportsRayQueries(g.__native?.gpu);
if(g.__native?.gpu)rt.registerRenderer({
  descriptor:{
    id:'raster',paradigm:'raster',priority:80,installed:true,
    features:['tsl','compute','custom-postfx','native-scene',...(rays?['hw-rt' as const]:[])],
    label:'ThreeRT Raster'
  },
  create(options?:Record<string,unknown>){
    if(!g.THREE)throw Error('A Three.js scene is required');
    return new g.THREE.WebGPURenderer({canvas:g.__threertGpuCanvas,...options});
  }
});
