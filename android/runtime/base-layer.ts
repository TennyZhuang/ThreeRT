export function vertexColor(root:any,minimum=0){
  const seen=new Set<any>(),stack=[root];
  let paint:any;
  while(stack.length&&seen.size<2048){
    const node=stack.pop();
    if(!node?.isNode||seen.has(node))continue;
    if(node.type==='AttributeNode'&&node.getAttributeName?.()==='color'){
      if(!minimum)return node;
      paint=node;
    }
    if(minimum&&(node.isStorageBufferNode||node.isAssignNode||node.isDiscardNode||node.isComputeNode))return;
    seen.add(node);
    if(node.getChildren)for(const child of node.getChildren())stack.push(child);
  }
  if(!stack.length&&seen.size>=minimum)return paint;
}

// For very large procedural base layers on static opaque meshes, use the
// authored RGB attribute as the base. Preserve the upper layer, its mask
// and the entire animated emission graph. No object or title identifiers.
export function simplifyBaseLayer(local:any,object:any){
  const blend=local.colorNode,a=object?.geometry?.attributes;
  if(!object?.isMesh||object.isInstancedMesh||object.isSkinnedMesh||object.isBatchedMesh||
     object.morphTargetInfluences?.length||a?.color?.itemSize!==3||a.normal?.itemSize!==3||
     a.position?.itemSize!==3||!local.isMeshStandardNodeMaterial||local.isMeshPhysicalNodeMaterial||
     local.transparent||!local.depthWrite||!local.depthTest||local.alphaTest||local.alphaTestNode||
     local.positionNode||local.vertexNode||local.fragmentNode||local.depthNode||local.opacityNode||
     local.maskNode||local.outputNode||local.map||local.envMap||!local.emissiveNode||
     blend?.method!=='mix'||!blend.cNode?.mix||blend.aNode?.method!=='mix')return false;
  const paint=vertexColor(blend.aNode,512);
  if(!paint)return false;
  local.colorNode=blend.cNode.mix(paint,blend.bNode);
  return true;
}
