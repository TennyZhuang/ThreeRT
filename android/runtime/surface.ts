// The large two-sided surface in this revision evaluates height derivatives
// across a face-dependent procedural graph. On the Adreno 610 that single
// draw can lose the Vulkan device. Preserve its two live tints, geometry,
// lighting, deformation, clipping and materials. Use the geometric normal
// instead of the fine bump detail. The speed preset also skips the grain.
export function simplifySurface(renderer:any,boot:any){
  if(boot?.game?.trial!=='anatomy'||!['mobile','rapid'].includes(boot.preset))return;
  const speed=boot.preset!=='mobile';
  const active=new WeakSet();
  const render=renderer._renderObjects;
  const tint=(n:any)=>n?.op==='*' && n.bNode?.method==='mix' && n.bNode.aNode?.value===1 &&
    (n.aNode?.isUniformNode&&n.aNode?.value?.isColor||n.aNode?.node?.isVertexColorNode) ? n.aNode : null;
  function adjust(mat:any){
    if(!mat?.isMeshPhysicalNodeMaterial||active.has(mat))return;
    active.add(mat);
    const node=mat.colorNode;
    const face=node?.condNode;
    if(face?.type==='FrontFacingNode'){
      const front=tint(node.ifNode),rear=tint(node.elseNode);
      if(!front||!rear)return;
      if(speed)mat.colorNode=new node.constructor(face,front,rear);
    }else if(speed&&tint(node)){
      mat.colorNode=tint(node);
    }else return;
    mat.normalNode=null;
    if(speed)mat.roughnessNode=null;
  }
  renderer._renderObjects=function(list:any[],...args:any[]){
    for(const item of list)adjust(item.material);
    return render.call(this,list,...args);
  };
}
