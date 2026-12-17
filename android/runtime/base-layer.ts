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
    if(minimum&&(node.isStorageBufferNode||node.isStorageTextureNode||node.isAssignNode||
       node.isDiscardNode||node.isComputeNode||node.isAtomicNode||node.isPassNode||
       node.isViewportTextureNode||node.isTextureNode||node.isReferenceNode||
       node.isFunctionCallNode||typeof node.getChildren!=='function'))return;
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
     local.maskNode||local.outputNode||local.map||local.envMap||
     blend?.method!=='mix'||!blend.cNode?.mix)return false;
  const paint=vertexColor(blend.aNode,512);
  if(!paint)return false;
  local.colorNode=blend.cNode.mix(paint,blend.bNode);
  return true;
}

// An opt-in display material may shade its opaque base using the original
// mesh normals. Leave authored colors, masks, roughness, face selection,
// texture maps and displacement intact, regardless of the TSL graph shape.
export function simplifyProceduralPhysical(local:any,object:any){
  const normal=object?.geometry?.attributes?.normal;
  if(!object?.isMesh||normal?.itemSize!==3||!local?.isMeshPhysicalNodeMaterial||!local.normalNode||
     local.flatShading||local.normalMap||local.bumpMap||local.displacementMap||local.map||
     local.transparent||!local.depthWrite||!local.depthTest||local.alphaTest||local.alphaTestNode||
     local.transmission||local.transmissionNode||local.vertexNode||local.fragmentNode||
     local.maskNode||local.outputNode||local.depthNode)return false;
  local.normalNode=null;
  return true;
}
