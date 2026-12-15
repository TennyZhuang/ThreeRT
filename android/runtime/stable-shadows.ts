// r187 includes shadowMap.enabled in every object's dynamic program key.
// Switching it off mid-round can retire the entire scene's TSL graph in one
// frame. For an already-rendered single sun, retain the graph and set its
// render-group shadow weight to zero. Both SunShadowNode and ShadowNode use
// mix(1, visibility, intensity). The old map is neither drawn nor displayed.

import {guardShadowToggle} from './lighting.ts';
const installed = new WeakSet<object>();
type Ready = {scene:any;light:any;shadow:any;map:any;depth:any;lifetime:{disposed:boolean}};

function caster(lights:any) {
  const list=lights?.getLights?.();
  if (!Array.isArray(list)) return;
  let sun;
  for (const l of list) {
    if (!l.castShadow) continue;
    if (sun || !(l.isSunLight || l.isDirectionalLight)) return;
    sun=l;
  }
  return sun;
}

function eligible(state:Ready,scene:any,light:any) {
  const s=light?.shadow;
  return !state.lifetime.disposed && state.scene===scene && state.light===light && state.shadow===s &&
    state.map===s.map && state.depth===s.map.depthTexture &&
    !s.shadowNode && !s.filterNode && Number.isFinite(s.intensity);
}

export function installStableShadows(renderer:any,boot:any) {
  const id=boot?.game?.trial;
  const active=id==='bull' ? boot.preset==='rapid'
    : (id==='candy'||id==='snowball') && (boot.preset==='rapid'||boot.preset==='mobile');
  if (!active || boot.tune==='stock' || !renderer?.backend?.isWebGPUBackend ||
      typeof renderer._renderObjects!=='function' || typeof renderer._renderObjectDirect!=='function' ||
      installed.has(renderer)) return;
  installed.add(renderer);
  guardShadowToggle(renderer);
  const warm=new WeakMap<object,Ready>();
  const targets=new WeakMap<object,{disposed:boolean}>();
  const render=renderer._renderObjects;

  // r187 runs object.onBeforeRender and object.onAfterRender outside its
  // direct draw. Keep the public settings intact for both callbacks, even
  // when an object triggers another render or the backend throws.
  function draw(this:any,object:any,material:any,scene:any,camera:any,lights:any,group:any,clip:any,pass:any) {
    const state=warm.get(lights),policy=this.shadowMap;
    if (!state || policy.enabled!==false || !eligible(state,scene,caster(lights)))
      return this._renderObjectDirect(object,material,scene,camera,lights,group,clip,pass);
    const s=state.shadow;
    const weight=s.intensity, automatic=s.autoUpdate, dirty=s.needsUpdate;
    try {
      policy.__trtSetEnabled ? policy.__trtSetEnabled(true) : (policy.enabled=true);
      s.intensity=0;
      s.autoUpdate=false;
      s.needsUpdate=false;
      return this._renderObjectDirect(object,material,scene,camera,lights,group,clip,pass);
    } finally {
      s.needsUpdate=dirty;
      s.autoUpdate=automatic;
      s.intensity=weight;
      policy.__trtSetEnabled ? policy.__trtSetEnabled(false) : (policy.enabled=false);
    }
  }

  renderer._renderObjects=function(list:any[],camera:any,scene:any,lights:any,pass:any) {
    const policy=this.shadowMap;
    if (!list.length || !lights || !scene?.isScene || policy?.type!==0 || policy.transmitted ||
        this.getRenderTarget() || this.xr?.isPresenting || this._precompilationState!=null)
      return render.call(this,list,camera,scene,lights,pass);
    const state=warm.get(lights);
    if (policy.enabled) {
      const result=render.call(this,list,camera,scene,lights,pass);
      // Only a successful on-screen pass can prime this lights node. Keep
      // track of disposal even when the title recycles its RenderTarget.
      const light=caster(lights), s=light?.shadow, map=s?.map;
      if ((!state || !eligible(state,scene,light)) && map?.depthTexture &&
          !s.shadowNode && !s.filterNode && typeof map.addEventListener==='function') {
        let lifetime=targets.get(map);
        if (!lifetime || lifetime.disposed) {
          const token={disposed:false};
          const dispose=()=>{
            token.disposed=true;
            map.removeEventListener('dispose',dispose);
          };
          map.addEventListener('dispose',dispose);
          targets.set(map,lifetime=token);
        }
        warm.set(lights,{scene,light,shadow:s,map,depth:map.depthTexture,lifetime});
      }
      return result;
    }
    const direct=this._handleObjectFunction;
    if (policy.enabled!==false || direct!==this._renderObjectDirect || !state ||
        !eligible(state,scene,caster(lights)))
      return render.call(this,list,camera,scene,lights,pass);
    try {
      this._handleObjectFunction=draw;
      return render.call(this,list,camera,scene,lights,pass);
    } finally {
      this._handleObjectFunction=direct;
    }
  };
}
