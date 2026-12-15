import {installCandyWarmup} from "./candy-warmup.ts";

// The broad table, backdrop props and light fittings in the pinned candy
// scene use the same r187 PBR setup as the glossy moving glaze. Preserve the
// artist's glaze and its injected nodes. For the rough opaque surfaces, use
// a compact TSL lighting model with the original lights, map, fog and PMREM.
const installed=new WeakSet<object>();
export function installCandyLighting(renderer:any,boot:any){
  installCandyWarmup(renderer,boot);
  if(boot?.game?.trial!=='candy'||boot.preset!=='rapid'||installed.has(renderer))return;
  const {THREE,TSL:T}=globalThis as any;
  const lib=renderer.library,from=lib?.fromMaterial;
  if(!T?.diffuseColor||!THREE?.LightingModel||!from)return;
  installed.add(renderer);
  function lighting(){
    const model=new THREE.LightingModel();
    model.direct=({lightDirection,lightColor,reflectedLight}:any)=>{
      const nDotL=T.normalView.dot(lightDirection).saturate();
      reflectedLight.directDiffuse.addAssign(lightColor.mul(nDotL));
    };
    model.indirect=(builder:any)=>{
      const {ambientOcclusion,irradiance,iblIrradiance,radiance,reflectedLight:r}=builder.context;
      const base=T.diffuseColor.rgb.mul(T.metalness.oneMinus()).mul(1/Math.PI);
      r.directDiffuse.mulAssign(base);
      r.indirectDiffuse.addAssign(irradiance.add(iblIrradiance).mul(base).mul(ambientOcclusion));
      if(radiance){
        // Keep a broad environment highlight, dropping the per-light GGX
        // terms and DFG lookup on these rough surfaces.
        const facing=T.normalView.dot(T.positionViewDirection).saturate().oneMinus();
        const fresnel=T.mix(T.vec3(.035),T.diffuseColor.rgb,T.metalness)
          .add(facing.pow(4).mul(.075)).mul(T.float(1).sub(T.roughness.mul(.5)));
        r.indirectSpecular.addAssign(radiance.mul(fresnel).mul(ambientOcclusion));
      }
    };
    return model;
  }
  lib.fromMaterial=function(m:any){
    const node=from.call(this,m);
    if(boot.preset!=='rapid'||!node?.isMeshStandardNodeMaterial||!m.isMeshStandardMaterial||
        m.isMeshPhysicalMaterial||m.isNodeMaterial||m.transparent||m.alphaTest||
        m.envMap||m.normalMap||m.roughnessMap||m.metalnessMap||!(m.roughness>=.45)||
        Object.hasOwn(m,'onBeforeCompile'))return node;
    node.setupLightingModel=lighting;
    node.setupVariants=()=>{
      T.metalness.assign(T.materialMetalness);
      T.roughness.assign(T.materialRoughness.max(.05));
    };
    return node;
  };
}
