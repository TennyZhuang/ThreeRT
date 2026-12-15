import {geometryRevision} from "./geometry.ts";

// The pinned scene's CPU animation expects tightly packed Float32 triples
// and scalar angles. The glTF loader can also return normalized accessors
// with padding, for which reading .array directly loses both conversions.
function packed(a:any,count:number,size:number) {
  return a?.isBufferAttribute && !a.isInterleavedBufferAttribute && !a.normalized &&
    a.itemSize===size && a.count===count && a.array instanceof Float32Array && a.array.length===size*count;
}

function quantized(a:any,count:number,size:number,ArrayType:any) {
  return a?.isInterleavedBufferAttribute && a.itemSize===size && a.normalized &&
    a.count===count && a.offset===0 && a.data?.stride===size+1 &&
    a.array instanceof ArrayType && a.array.length===count*(size+1);
}

export function decodeAttributes(geometry:any) {
  const attributes=geometry?.attributes;
  if (!geometry?.isBufferGeometry || !attributes) return false;
  const {position,normal,_hinge:pivot,_axis:axis,_theta:angle}=attributes;
  const count=position?.count;
  if (!Number.isInteger(count) || count<1 || count>65536 || !packed(position,count,3) ||
      !packed(pivot,count,3) || !quantized(axis,count,3,Int16Array) || !quantized(normal,count,3,Int16Array) ||
      !(packed(angle,count,1) || quantized(angle,count,1,Uint16Array))) return false;
  function unpack(a:any) {
    const values=new Float32Array(count*a.itemSize);
    for(let i=0,k=0;i<count;i++){
      values[k++]=a.getX(i);
      if (a.itemSize===3) {
        values[k++]=a.getY(i);
        values[k++]=a.getZ(i);
      }
    }
    // Construct in the guest's own copy of Three.
    const attribute=new position.constructor(values,a.itemSize,false);
    attribute.name=a.name;
    attribute.setUsage(a.data.usage);
    return attribute;
  }
  // The hook runs before the scene captures input views. Use the same
  // decoded arrays for CPU animation, raycasts, bounds and GPU uploads.
  const n=unpack(normal),a=unpack(axis),w=angle.isInterleavedBufferAttribute?unpack(angle):angle;
  geometry.setAttribute("normal",n);
  geometry.setAttribute("_axis",a);
  if (w!==angle) geometry.setAttribute("_theta",w);
  return true;
}

export function supportsAnatomy(boot:any) {
  const game=boot?.game;
  return game?.trial==="anatomy" && boot.tune!=="stock" &&
    game.revision?.modules?.[game.entry]?.sha256===geometryRevision;
}

// Restrict the additional reduction to independent, static, single-sided
// surfaces. The ordinary simplifier still locks their boundary vertices and
// scores normal deviations. Never simplify the animated channels above.
export function anatomyBudget(o:any,g:any) {
  const m=o?.material,p=g.attributes?.position,n=g.attributes?.normal;
  if (!g.index || g.__threeRTBatch || o?.type!=="Mesh" || o.isInstancedMesh || o.isSkinnedMesh ||
      !m?.isMeshPhysicalNodeMaterial || m.side!==0 || m.transparent || m.opacity!==1 || !m.depthWrite ||
      !m.depthTest || m.transmission || m.vertexNode || m.positionNode || m.displacementMap ||
      m.map || m.normalMap || m.alphaTest || m.alphaTestNode || m.opacityNode ||
      !p || !n || n.itemSize!==3 || p.count>32000 || Object.keys(g.attributes).length!==2 ||
      (p.data??p).version!==0 || g.index.version!==0) return;
  return {ratio:Math.max(.10,72/g.index.count),tolerance:.008,permissive:false};
}

export function installAnatomy(boot:any) {
  const host=globalThis as any;
  if (supportsAnatomy(boot)) host.__threeRTDecode=decodeAttributes;
  else if (host.__threeRTDecode===decodeAttributes) delete host.__threeRTDecode;
}
