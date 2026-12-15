// Front end for threert-raster. A page can use the host's copy of Three or
// carry its own r187. All of its nodes, constructors and callbacks must belong
// to the same Three instance. Do not construct a second renderer or canvas.
import {installProjection,projectionStats} from './project.ts';
import {installPrograms} from './programs.ts';
import {installNodeUpdates} from './node-updates.ts';
import {installForward,forwardStats} from './forward.ts';
import {installPipelineCache,pipelineStats} from './cache.ts';
import {directOutput} from './output.ts';

export interface RasterOptions {
  /** The optional fast program specializes supported opaque draws only. */
  quality?:'standard'|'performance';
  report?:(stats:Record<string,unknown>)=>void;
}
const installed=new WeakSet<object>();

export function installRaster(renderer:any,options:RasterOptions={}){
  if(installed.has(renderer))return renderer;
  const g=globalThis as any;
  if(!g.__native?.raster?.createProjection||!renderer.backend?.isWebGPUBackend)
    throw Error('ThreeRT native raster backend unavailable');
  const fast=options.quality==='performance';
  if(fast&&renderer.hasInitialized?.())throw Error('Select performance quality before init()');
  const config={preset:fast?'rapid':'original',report:options.report};
  renderer.isThreeRTRenderer=true;
  installPrograms(renderer);
  installProjection(renderer,config);
  installNodeUpdates(renderer,config);
  installPipelineCache(renderer);
  if(fast){
    renderer._samples=0;
    directOutput(renderer);
    installForward(renderer,config);
  }
  renderer.rasterStats=()=>({
    projection:projectionStats(renderer),
    programs:pipelineStats(renderer),
    forward:forwardStats(renderer)
  });
  installed.add(renderer);
  return renderer;
}
