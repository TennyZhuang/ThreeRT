// Three r188 has a fallback renderer in its default WebGPU entry. Build our local
// runtime from upstream sources with only the WebGPU backend. Keep the upstream
// renderer, device, node library and material code shared with three/tsl. (The load filters take either path
// separator: esbuild passes Windows paths with backslashes.)
import type {Plugin} from 'esbuild';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
export function nativeThree():Plugin{
  const base=resolve(import.meta.dirname,'../../node_modules/three/src');
  return {
    name:'three-android-webgpu',
    setup(build){
      // Bare `three` is the same build. packages/three's modules written for vanilla Three.js (lines, geometry,
      // textures, renderer, …) import "three", which would otherwise bring build/three.module.js: a second Three.js in
      // the bundle (2 MB more to parse and keep, its own classes, "Multiple instances of Three.js being imported").
      // They use only names Three.WebGPU.js also exports (WebGLRenderTarget is in its core).
      build.onResolve({filter:/^three(\/(webgpu|tsl))?$/},({path})=>({
        path:resolve(base,path==='three/tsl'?'Three.TSL.js':'Three.WebGPU.js')
      }));
      build.onLoad({filter:/[\\/]src[\\/]Three\.WebGPU\.js$/},async ({path})=>{
        const source=await readFile(path,'utf8');
        return {contents:source.split('\n').filter(line=>!line.includes('/webgl-fallback/')).join('\n')};
      });
      // A migrated synchronous renderer can draw, export a PNG and dispose
      // in one turn. r188's only asynchronous initialization work is acquiring
      // a device. Keep its public promise and managers intact. A secondary
      // renderer borrowing the ready device skips acquisition and lets the
      // owner retain the loss/error handlers for the lifetime of the device.
      build.onLoad({filter:/[\\/]src[\\/]renderers[\\/]common[\\/]Renderer\.js$/},async ({path})=>{
        const source=await readFile(path,'utf8');
        const begin=source.indexOf('async init() {');
        const at=source.indexOf('await backend.init( this );',begin);
        if(begin<0||at<0||!source.slice(begin,at).includes('new Promise( async')||
           source.slice(begin,at).includes('await '))throw Error('Review Three initialization order');
        const fast='if ( backend.__threeRTBorrowed && backend.parameters.device ) { '+
          'backend.__threeRTBind( this, backend.parameters.device, true ); } else ';
        return {contents:source.slice(0,at)+fast+source.slice(at)};
      });
      build.onLoad({filter:/[\\/]src[\\/]renderers[\\/]webgpu[\\/]WebGPUBackend\.js$/},async ({path})=>{
        const source=await readFile(path,'utf8');
        const parent=await readFile(resolve(base,'renderers/common/Backend.js'),'utf8');
        const bind=source.indexOf('this.compatibilityMode = ! device.features.has');
        const loss=source.indexOf('device.lost.then(',bind);
        const assign=source.indexOf('this.device = device;',loss);
        // r188 configures a canvas on first use. Device assignment ends init().
        if(!/async init\( renderer \)\s*\{\s*this\.renderer = renderer;\s*\}/.test(parent)||
           bind<0||loss<bind||assign<loss||!/^\s*}/.test(source.slice(assign+'this.device = device;'.length))||
           source.slice(bind,assign).includes('await '))
          throw Error('Review Three WebGPU device binding before upgrading');
        return {contents:source.slice(0,bind)+
          'this.__threeRTBind( renderer, device, false );\n}\n'+
          '__threeRTBind( renderer, device, borrowed ) {\n'+
          'if ( borrowed ) this.renderer = renderer;\n'+
          source.slice(bind,loss)+'if ( ! borrowed ) {\n'+source.slice(loss,assign)+'}\n'+source.slice(assign)};
      });
      build.onLoad({filter:/[\\/]src[\\/]renderers[\\/]webgpu[\\/]WebGPURenderer\.js$/},async ({path})=>{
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
