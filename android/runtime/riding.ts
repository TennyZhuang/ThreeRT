// Reduce texture fetches in a verified, single WebGPU graph. Keep the rider,
// base coat, baked color and the changing arena marks, including their native
// uniforms. The high-detail profile keeps the publisher's whole graph.
import {arenaNormal,installArena} from './bull.ts';

export function ridingDetail(renderer:any,boot:any){
  if(boot?.game?.trial!=='bull'||boot.preset!=='rapid')return;
  const rapid=boot.tune!=='stock'&&renderer.backend?.isWebGPUBackend;
  if(rapid)installArena(renderer);
  const fixed=new WeakSet();
  function adjust(m:any,g:any){
    if(!m?.isNodeMaterial||fixed.has(m)||!g)return;
    fixed.add(m);
    const color=m.colorNode,normal=m.normalNode;
    if(g.attributes?.coatColour&&g.attributes?.coatLength&&m.name==='bull coat'&&
       color?.method==='mix'&&normal?.method==='normalize'){
      let base=color.bNode;
      for(let i=0;i<8&&base?.op==='*';i++)base=base.aNode;
      if(base?.name==='coatOwn'&&base.isVarNode){
        color.bNode=base;
        m.normalNode=null;
      }
    }
    const map=color?.aNode?.aNode;
    if(normal?.type==='NormalMapNode'&&normal.node?.method==='mix'&&map?.method==='mix'&&
       normal.node.cNode===map.cNode&&color.op==='*'&&color.aNode.op==='*'&&
       map.aNode?.node?.isTextureNode&&normal.node.aNode?.node?.isTextureNode){
      color.aNode.aNode=map.aNode;
      normal.node=normal.node.aNode;
      if(rapid)arenaNormal(m,g,renderer);
    }
  }
  const list=renderer._renderObjects;
  renderer._renderObjects=function(items:any[],...rest:any[]){
    for(const item of items)adjust(item.material,item.geometry);
    return list.call(this,items,...rest);
  };
}
