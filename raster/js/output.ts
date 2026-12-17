// The Android host bundles this module twice (runtime.js through
// installRaster, player.js through configureDisplay) around one renderer.
// Marks in the realm-wide symbol registry let neither copy wrap what the other
// already wrapped. With a WeakMap of each copy's own, every material rebuild
// wrapped the other copy's wrapper again, stacking one more tone map and sRGB
// encode each time.
const DIRECT=Symbol.for('threert.raster.directOutput');
// Optional mobile preset. Inline the final color transform in screen shaders.
// Linear intermediate targets and shadow maps retain their own output stages.
// This is an explicit tradeoff for transparency because blending now follows
// the color transform. Never use this preset for same-settings comparisons.
export function directOutput(renderer:any, enabled:()=>boolean = ()=>true){
  if(renderer[DIRECT])return;
  Object.defineProperty(renderer,DIRECT,{value:enabled,configurable:true});
  // A renderer can alternate between a linear pipeline and a direct screen
  // pass. Preserve its original output decision when drawing the former.
  let owner=renderer;
  while(owner&&!Object.hasOwn(owner,'needsFrameBufferTarget'))owner=Object.getPrototypeOf(owner);
  const original=owner&&Object.getOwnPropertyDescriptor(owner,'needsFrameBufferTarget');
  const lib=renderer.library;
  const from=lib.fromMaterial;
  lib.fromMaterial=function(material:any){
    const node=from.call(this,material);
    if(!node?.setupOutput||node.setupOutput[DIRECT])return node;
    const setup=node.setupOutput;
    const output=function(this:any,builder:any,color:any){
      const result=setup.call(this,builder,color);
      if(!builder.renderer?.[DIRECT]?.()||builder.renderer.getRenderTarget()||!result?.renderOutput)return result;
      return result.renderOutput(builder.renderer.toneMapping,builder.renderer.outputColorSpace);
    };
    Object.defineProperty(output,DIRECT,{value:true});
    // r187 enumerates material properties when building shader cache keys.
    // An own enumerable method on a previously untouched NodeMaterial causes
    // every first needsUpdate to compile a new graph with identical WGSL.
    const own=Object.getOwnPropertyDescriptor(node,'setupOutput');
    Object.defineProperty(node,'setupOutput',{value:output,
      enumerable:own?.enumerable??false,writable:true,configurable:true});
    return node;
  };
  Object.defineProperty(renderer,'needsFrameBufferTarget',{
    get:()=>enabled()?false:original?.get?original.get.call(renderer):original?.value,
    configurable:true
  });
}
