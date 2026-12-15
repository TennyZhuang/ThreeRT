// The large two-sided surface in this revision evaluates height derivatives
// across a face-dependent procedural graph. On the Adreno 610 that single
// draw can lose the Vulkan device. Preserve its two live tints, geometry,
// lighting, deformation, clipping and materials. Use the geometric normal
// instead of the fine bump detail. The speed preset also skips the grain.
import {mobileTone} from './derby.ts';

function findUniform(node:any,seen=new Set<any>()):any{
  if(!node||typeof node!=='object'||seen.has(node))return null;
  if(node.isUniformNode)return node.constructor;
  seen.add(node);
  if(typeof node.getChildren==='function'){
    for(const child of node.getChildren()){
      const ctor=findUniform(child,seen);
      if(ctor)return ctor;
    }
  }
  return null;
}

export function simplifySurface(renderer:any,boot:any){
  if(boot?.game?.trial!=='anatomy'||!['mobile','rapid'].includes(boot.preset))return;
  const speed=boot.preset!=='mobile';
  const active=new WeakSet();
  const render=renderer._renderObjects;
  let Uniform:any,exposure:any;
  const lib=renderer.library,from=lib?.fromMaterial;
  if(speed&&typeof from==='function'){
    lib.fromMaterial=function(material:any){
      adjust(material);
      const base=from.call(this,material);
      if(!base?.setupOutput||material.isShadowPassMaterial)return base;
      Uniform??=findUniform(material.colorNode)||findUniform(material.roughnessNode)||
        findUniform(material.sheenColorNode)||findUniform(material.clearcoatNode)||findUniform(material.normalNode);
      const local=Object.create(base);
      const setupOutput=function(this:any,builder:any,color:any){
        const output=base.setupOutput.call(this,builder,color);
        const r=builder.renderer;
        if(!output?.isRenderOutputNode||r.getRenderTarget()||!Number.isFinite(r.toneMappingExposure))return output;
        Uniform??=findUniform(color)||findUniform(output.colorNode);
        if(!Uniform)return output;
        if(!exposure){
          exposure=new Uniform(r.toneMappingExposure);
          exposure.onRenderUpdate(({renderer}:any)=>renderer.toneMappingExposure);
        }
        return mobileTone(output,exposure,!material.transparent&&!material.alphaToCoverage);
      };
      Object.defineProperty(local,'setupOutput',{value:setupOutput,enumerable:false,writable:true,configurable:true});
      return local;
    };
  }
  const tint=(n:any)=>n?.op==='*' && n.bNode?.method==='mix' && n.bNode.aNode?.value===1 &&
    (n.aNode?.isUniformNode&&n.aNode?.value?.isColor||n.aNode?.node?.isVertexColorNode) ? n.aNode : null;
  function adjust(mat:any){
    if(Array.isArray(mat)){for(let i=0;i<mat.length;i++)adjust(mat[i]);return;}
    if(!mat?.isMeshPhysicalNodeMaterial||active.has(mat))return;
    active.add(mat);
    const node=mat.colorNode;
    const face=node?.condNode;
    if(face?.type==='FrontFacingNode'){
      const front=tint(node.ifNode),rear=tint(node.elseNode);
      if(!front||!rear)return;
      if(front.isUniformNode)Uniform??=front.constructor;
      if(speed)mat.colorNode=new node.constructor(face,front,rear);
    }else if(mat.vertexColors&&mat.side===2&&node?.op==='*'&&node.aNode?.node?.isVertexColorNode&&mat.normalNode){
      if(speed)mat.colorNode=node.aNode;
    }else if(speed&&tint(node)){
      const t=tint(node);
      if(t?.isUniformNode)Uniform??=t.constructor;
      mat.colorNode=t;
    }else if(!speed){
      return;
    }
    mat.normalNode=null;
    if(speed&&!mat.vertexColors)mat.roughnessNode=null;
  }
  renderer._renderObjects=function(list:any[],...args:any[]){
    for(let i=0,n=list.length;i<n;i++)adjust(list[i].material);
    return render.call(this,list,...args);
  };
}
