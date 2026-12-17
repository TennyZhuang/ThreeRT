import {registerLocalLight} from './local-lights.ts';
import {approximateMaterials,renderPolicy} from './policy.ts';
import {reducedLighting} from './budget.ts';
// Reuse the guest's own r187 TSL types and uniforms. Mixing classes from
// separate copies of Three breaks their node stacks and light registrations.
// This optional tier trades glossy reflections for diffuse lighting. Keep
// maps, normals, vertex nodes (including skinning), lights, shadows and AO.
export function installLighting(boot:any) {
  const enabled=boot?.preset==='rapid';
  const adaptive=boot?.adaptive&&(boot.preset==='mobile'||
    renderPolicy(boot).levels?.some(s=>s.post==='inline-tonemap'&&s.rasterQuality==='performance'));
  let lambert:any;
  return function register(name:string, ctor:any){
    if(name==='isPointLight'||name==='isSpotLight')registerLocalLight(ctor);
    if(!enabled&&!adaptive)return ctor;
    if(name==='isMeshLambertNodeMaterial')lambert=ctor.prototype;
    if(name==='isMeshStandardNodeMaterial'||name==='isMeshPhysicalNodeMaterial'){
      const p=ctor.prototype;
      const setup=p.setupLightingModel, variants=p.setupVariants;
      // The diffuse path still accounts for the scene's IBL irradiance.
      // Keep per-material reflections and transmission on the original model.
      const supported=(mat:any,builder?:any)=>lambert && approximateMaterials(boot) &&
        !mat.transmissionNode && !(mat.transmission>0) && !mat.envMap &&
        (!builder?.scene?.environment || boot.deviceProfile?.tileBandwidthConstrained);
      p.setupLightingModel=function(builder:any){
        if(!enabled&&!reducedLighting(builder.renderer)||!supported(this,builder))return setup.call(this,builder);
        const light=lambert.setupLightingModel.call(this,builder);
        const indirect=light.indirect;
        light.indirect=function(b:any){
          const c=b.context;
          if(c.iblIrradiance)c.irradiance.addAssign(c.iblIrradiance);
          return indirect.call(this,b);
        };
        return light;
      };
      p.setupVariants=function(builder:any){
        if(!enabled&&!reducedLighting(builder.renderer)||!supported(this,builder))return variants.call(this,builder);
      };
    }
    return ctor;
  };
}

export function reduceDynamicMips(renderer:any,boot:any) {
  if(boot.preset!=='rapid')return;
  const previous=renderer.backend.createTexture;
  renderer.backend.createTexture=function(texture:any,opts:any){
    if(texture.isCanvasTexture && (texture.image?.width??0)<=512 && texture.generateMipmaps){
      texture.generateMipmaps=false;
      texture.minFilter=1006; // LinearFilter
    }
    return previous.call(this,texture,opts);
  };
}
