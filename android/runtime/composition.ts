// These revisions use a single color pass followed by a stack of screen effects.
// Use its own scene, lights, materials, animation and camera. Mobile omits the
// full-size velocity/normal attachments, tracking passes and post-processing.
export function composition(boot:any, report:(m:any)=>void) {
  const id=boot?.game?.trial;
  if(!['mobile','rapid'].includes(boot?.preset)||!['bull','anatomy'].includes(id))return ()=>{};
  const passes=new Set<any>();
  const pending=new Set<any>();
  const log=(data:object)=>{if(boot.diagnostic)report({type:'diagnostic',composition:data});};
  return (node:any)=>{
    if(node.isPassNode&&node.scope==='color'&&node.scene?.isScene){
      passes.add(node);pending.add(node);
      const dispose=node.dispose;
      if(dispose)node.dispose=function(){passes.delete(this);pending.delete(this);return dispose.call(this);};
      log({source:id,passes:passes.size});
    }
    if(node.isRenderPipeline){
      // A title can prepare separate menu and gameplay pipelines up front.
      // Each verified pipeline is constructed immediately after its own single
      // color pass. Keep this association even if the active view changes.
      const linked=pending.size===1?pending.values().next().value:null;
      pending.clear();
      const render=node.render;
      let prior='';
      node.render=function(){
        const pass=passes.has(linked)?linked:null;
        const use=pass?.scene?.isScene&&pass?.camera?.isCamera&&!this.renderer.xr?.isPresenting;
        const label=use?'scene':'pipeline';
        if(label!==prior){prior=label;log({id,mode:label,passes:passes.size});}
        if(!use)return render.call(this);
        return this.renderer.render(pass.scene,pass.camera);
      };
    }
  };
}

// This title models fur as ten nearly coincident, separately skinned shells.
// Retain the original base coat and two evenly spaced layers on small screens.
// Do not modify the scene graph, material, hit testing or animation tracks.
export function reduceFur(renderer:any,boot:any) {
  if(!['mobile','rapid'].includes(boot.preset)||boot.game?.trial!=='bull')return;
  const draw=renderer.renderObject;
  renderer.renderObject=function(object:any, scene:any, camera:any, geometry:any, material:any,
    group:any, lights:any, clipping:any, pass:any) {
    if(object.isSkinnedMesh && geometry.attributes.coatLength && geometry.attributes.coatColour &&
       material.name==='bull coat, fuzz' && (boot.preset==='mobile'?/^coat layer (?:[1235679]|10)$/:/^coat layer (?:[1-9]|10)$/).test(object.name))return;
    return draw.call(this,object,scene,camera,geometry,material,group,lights,clipping,pass);
  };
}
