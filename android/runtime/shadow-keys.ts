// In r187 NodeManager.getCacheKey includes the global shadow switch even
// when the light list has no shadow casters. ENT changes that preference
// during playback. The switch is inert for these four lights, but letting
// it into the key can discard every resident TSL graph in the same frame.
import {guardShadowToggle} from './lighting.ts';
const installed=new WeakSet<object>();
export function installUnshadowedKeys(renderer:any,boot:any){
  if(boot?.game?.trial!=='anatomy'||boot.preset!=='rapid'||boot.tune==='stock'||
      !renderer.backend?.isWebGPUBackend||installed.has(renderer))return;
  installed.add(renderer);
  guardShadowToggle(renderer);
  function attach(manager:any){
    const get=manager.getCacheKey;
    if(!get||!renderer.shadowMap||!renderer.info)return;
    let previous:any,frame=-1,none=false;
    manager.getCacheKey=function(scene:any,lights:any){
      const policy=renderer.shadowMap;
      if(!policy.enabled)return get.call(this,scene,lights);
      // NodeManager itself memoizes the scene/light pair per info.calls.
      // Inspect the live lights at that granularity, including nested views.
      if(previous!==lights||frame!==renderer.info.calls){
        const list=lights?.getLights?.();
        none=Array.isArray(list)&&list.length>0&&list.every((l:any)=>
          l.isLight&&!l.castShadow&&!l.isLightNode&&!l.shadowNode);
        previous=lights;frame=renderer.info.calls;
      }
      if(!none)return get.call(this,scene,lights);
      const enabled=policy.enabled;
      try{
        policy.__trtSetEnabled ? policy.__trtSetEnabled(false) : (policy.enabled=false);
        return get.call(this,scene,lights);
      }finally{policy.__trtSetEnabled ? policy.__trtSetEnabled(enabled) : (policy.enabled=enabled);}
    };
  }
  if(renderer._nodes)return attach(renderer._nodes);
  const render=renderer._renderObjects;
  let attached=false;
  renderer._renderObjects=function(...args:any[]){
    if(!attached&&this._nodes){
      attach(this._nodes);
      attached=true;
    }
    return render.apply(this,args);
  };
}
