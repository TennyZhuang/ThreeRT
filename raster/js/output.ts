const direct=new WeakSet<object>();
const wrapped=new WeakMap<object,Function>();
// Optional mobile preset. Inline the final color transform in screen shaders.
// Linear intermediate targets and shadow maps retain their own output stages.
// This is an explicit tradeoff for transparency because blending now follows
// the color transform. Never use this preset for same-settings comparisons.
export function directOutput(renderer:any){
  if(direct.has(renderer))return;
  direct.add(renderer);
  const lib=renderer.library;
  const from=lib.fromMaterial;
  lib.fromMaterial=function(material:any){
    const node=from.call(this,material);
    if(!node?.setupOutput||wrapped.get(node)===node.setupOutput)return node;
    const setup=node.setupOutput;
    const output=function(this:any,builder:any,color:any){
      const result=setup.call(this,builder,color);
      if(!direct.has(builder.renderer)||builder.renderer.getRenderTarget()||!result?.renderOutput)return result;
      return result.renderOutput(builder.renderer.toneMapping,builder.renderer.outputColorSpace);
    };
    // r187 enumerates material properties when building shader cache keys.
    // An own enumerable method on a previously untouched NodeMaterial causes
    // every first needsUpdate to compile a new graph with identical WGSL.
    const own=Object.getOwnPropertyDescriptor(node,'setupOutput');
    Object.defineProperty(node,'setupOutput',{value:output,
      enumerable:own?.enumerable??false,writable:true,configurable:true});
    wrapped.set(node,output);
    return node;
  };
  Object.defineProperty(renderer,'needsFrameBufferTarget',{get:()=>false,configurable:true});
}
