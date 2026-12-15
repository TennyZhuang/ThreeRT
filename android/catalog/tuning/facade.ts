import {vertexColor} from '../../runtime/base-layer.ts';

// Optional visual profile for merged, axis-aligned scenery. The profile
// supplies dimensions, never executable game code. Keep the original mesh,
// vertex palette, normal, scene lights, fog and time-of-day intensity.
export type Facade = {
  objects:readonly string[];
  floorHeight:number;
  columnWidth:number;
  ground:number;
};

// Only a temporary display material may be passed here. Build with the
// source's TSL constructors so the two copies of r187 never share a stack.
export function simplifyFacade(local:any,object:any,profile:Facade){
  if(!(profile.floorHeight>0&&profile.columnWidth>0&&profile.ground>0)||
     !object?.isMesh||object.isInstancedMesh||object.isSkinnedMesh||
     !profile.objects.includes(object.name)||!local.isMeshStandardNodeMaterial||
     local.isMeshPhysicalNodeMaterial||local.transparent||local.alphaTest||local.fragmentNode||
     local.positionNode||local.vertexNode||local.depthNode||local.opacityNode||local.map||
     local.emissiveMap||local.alphaTestNode||!local.depthWrite||!local.depthTest)return false;
  const a=object.geometry?.attributes;
  const glow=local.emissiveNode;
  if(a?.position?.itemSize!==3||a.color?.itemSize!==3||a.normal?.itemSize!==3||
     glow?.op!=='*'||!glow.bNode?.isUniformNode||typeof glow.bNode.value!=='number')return false;
  const paint=vertexColor(local.colorNode);
  if(!paint?.mul||!paint.fract)return false;
  const Attribute=paint.constructor;
  const p=new Attribute('position','vec3'),normal=new Attribute('normal','vec3');
  const x=p.x.add(p.z).div(profile.columnWidth);
  const y=p.y.sub(profile.ground).div(profile.floorHeight);
  // Fade the grid below one pixel instead of aliasing distant lit windows.
  const coverage=(v:any,w:number)=>v.fract().sub(.5).abs().sub(w)
    .div(v.fwidth().abs().max(.03)).add(.5).clamp().oneMinus();
  const side=normal.y.abs().oneMinus();
  const panes=coverage(x,.315).mul(coverage(y,.28)).mul(y.step(0)).mul(side);
  const hash=x.floor().mul(.1031).add(y.floor().mul(.11369)).fract();
  const lights=hash.mul(hash.add(17.17)).fract();
  const tint=(weight:number,r:number,g:number,b:number)=>paint.r.mul(weight).add(r)
    .toVec3(paint.g.mul(weight).add(g),paint.b.mul(weight).add(b));
  const amber=tint(.36,.64,.51,.34);
  // The ground floor has continuous glazing with narrow mullions. Keep
  // authored signs, awnings, lights and doors as independent draws.
  const street=p.y.div(profile.ground).sub(.45).abs().step(.365).oneMinus().mul(side);
  const glass=coverage(x.mul(2),.46).mul(street);
  const interior=coverage(p.y.mul(1.2),.45).mul(glass);
  const tintBias=x.mul(.25).floor().mul(.38197).fract();
  const shelves=x.mul(9).floor().mul(.173).add(p.y.mul(1.2).floor().mul(.37)).fract();
  const shade=shelves.mul(.42).add(.38).mul(p.y.mul(.35).clamp());
  const shop=tint(.075,.042,.021,.01).mul(tintBias.mul(1.8).add(.16)).mul(interior).mul(shade);
  local.colorNode=paint.mul(panes.mul(.77).add(glass.mul(.87)).oneMinus());
  local.emissiveNode=amber.mul(lights.step(.78)).mul(lights.mul(.36).add(.08)).mul(panes)
    .add(shop).mul(glow.bNode);
  local.normalNode=null;
  return true;
}
