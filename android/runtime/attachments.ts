// A presentation pass can replace a multi-output scene with a single color
// target. A material can also supply its own MRT, independently of the pass.
// Leaving an emissive-only override in place would produce an empty fragment
// output when Three looks up the missing attachment on its internal target.
export type ColorPlan = 'direct' | 'project' | 'pipeline';

function emissionOnly(material:any, mrt:any) {
  const nodes=mrt?.outputNodes;
  return !!(mrt?.isMRTNode && nodes && Object.keys(nodes).length===1 &&
    Object.hasOwn(nodes,'emissive') && nodes.emissive?.isNode &&
    material?.isNodeMaterial && !material.fragmentNode && !material.outputNode &&
    !material.isShadowPassMaterial);
}

export function colorPlan(pass:any, renderer:any):ColorPlan {
  if(renderer.getMRT?.())return 'pipeline';
  const mrt=pass?._mrt;
  if(!mrt)return 'direct';
  const outputs=mrt.outputNodes, scene=pass.scene;
  const traverse=scene?.traverseVisible??scene?.traverse;
  if(!outputs?.output||typeof traverse!=='function')return 'pipeline';

  // Do not cache a decision by scene identity. The next frame may have a new
  // material, a previously hidden subtree, or a replacement attachment set.
  let local=false, unsafe=false;
  function inspect(m:any){
    const extra=m?.mrtNode;
    if(!extra)return;
    local=true;
    if(!outputs.emissive||!emissionOnly(m,extra))unsafe=true;
  }
  traverse.call(scene,(o:any)=>{
    if(unsafe)return;
    if(Array.isArray(o.material))o.material.forEach(inspect);
    else inspect(o.material);
  });
  if(unsafe)return 'pipeline';
  if(!local)return 'direct';
  const lib=renderer.library;
  if(!renderer.backend?.isWebGPUBackend || typeof lib?.fromMaterial!=='function' ||
     typeof renderer.getMRT!=='function' || typeof renderer.getRenderTarget!=='function')return 'pipeline';
  const own=Object.getOwnPropertyDescriptor(lib,'fromMaterial');
  return (own?own.writable:Object.isExtensible(lib))?'project':'pipeline';
}

// Run only around the chosen synchronous display draw. Three may enter a
// shadow, cube or texture pass during that draw. Scope the view to compilation
// of a single internal screen attachment and restore inherited methods too.
export function withColorOutput<T>(renderer:any,plan:Exclude<ColorPlan,'pipeline'>,draw:()=>T):T {
  if(plan==='direct')return draw();
  const lib=renderer.library;
  const original=lib.fromMaterial;
  const own=Object.getOwnPropertyDescriptor(lib,'fromMaterial');
  function projected(this:any,...args:any[]){
    const source=original.apply(this,args);
    const target=renderer.getRenderTarget();
    if(renderer.getMRT()||!target?.isPostProcessingRenderTarget||target.textures?.length!==1||
       !emissionOnly(source,source?.mrtNode))return source;
    return Object.create(source,{mrtNode:{value:null,writable:true,configurable:true}});
  }
  Object.defineProperty(lib,'fromMaterial',own?{...own,value:projected}:
    {value:projected,writable:true,configurable:true});
  try{return draw();}
  finally{
    if(lib.fromMaterial===projected){
      if(own)Object.defineProperty(lib,'fromMaterial',own);
      else delete lib.fromMaterial;
    }
  }
}
