// Three r187 has a fallback renderer in its default WebGPU entry. Build our local
// runtime from upstream sources with only the WebGPU backend. Keep the upstream
// renderer, device, node library and material code shared with three/tsl.
import type {Plugin} from 'esbuild';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
export function nativeThree():Plugin{
  const base=resolve(import.meta.dirname,'../../node_modules/three/src');
  return {
    name:'three-android-webgpu',
    setup(build){
      build.onResolve({filter:/^three\/(webgpu|tsl)$/},({path})=>({
        path:resolve(base,path==='three/webgpu'?'Three.WebGPU.js':'Three.TSL.js')
      }));
      build.onLoad({filter:/\/src\/Three\.WebGPU\.js$/},async ({path})=>{
        const source=await readFile(path,'utf8');
        return {contents:source.split('\n').filter(line=>!line.includes('/webgl-fallback/')).join('\n')};
      });
      build.onLoad({filter:/\/src\/renderers\/webgpu\/WebGPURenderer\.js$/},async ({path})=>{
        const source=await readFile(path,'utf8');
        const begin=source.indexOf('let BackendClass;'),end=source.indexOf('const backend = new BackendClass( parameters );');
        if(begin<0||end<begin)throw Error('Review Three renderer selection before upgrading');
        const contents=source.slice(0,begin).replace(/^import WebGLBackend .*$/m,'')
          +'const BackendClass = WebGPUBackend;\nparameters = { ...parameters, getFallback:null };\n'
          +source.slice(end);
        return {contents};
      });
      build.onResolve({filter:/webgl-fallback\//},({path})=>{
        throw Error('WebGL dependency in native runtime: '+path);
      });
    }
  };
}
