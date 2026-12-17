import type {RenderPolicy} from './policy.ts';

// r187 includes light IDs in LightsNode.customCacheKey. Replacing an analytic
// light can invalidate every material in the view. Reuse render-list slots,
// never the publisher's own lights. A bundle can carry another copy of Three.
const constructors=new WeakSet<Function>();
export function registerLocalLight(ctor:any) {
  const p=ctor?.prototype;
  if(p&&Object.getOwnPropertyDescriptor(p,'power')?.get&&Object.hasOwn(p,'copy')&&
     Object.hasOwn(p,'dispose'))constructors.add(ctor);
}

function ordinary(light:any){
  if(!constructors.has(light.constructor)||light.castShadow||light.map||light.colorNode||light.iesMap)return false;
  if(light.isSpotLight&&!light.target?.matrixWorld)return false;
  const node=light._lightNode;
  return !node||node.type===(light.isSpotLight?'SpotLightNode':'PointLightNode');
}

function copyUniforms(slot:any,light:any){
  slot.matrixWorld.copy(light.matrixWorld);
  slot.color.copy(light.color);
  slot.intensity=light.intensity;
  slot.distance=light.distance;
  slot.decay=light.decay;
  if(light.isSpotLight){
    slot.angle=light.angle;
    slot.penumbra=light.penumbra;
    slot.target.matrixWorld.copy(light.target.matrixWorld);
  }
}

export function localLightBudget() {
  type Entry={light:any;shared:boolean;score:number;order:number};
  type Slots={used:number;items:any[]};
  // r187 shares a LightsNode per scene, even across temporary cameras
  // with different RenderLists. The program key belongs to that node.
  const views=new WeakMap<object,Map<Function,Slots>>();
  const rank:Entry[]=[];
  const kinds=new Set<Function>();
  const byId=(a:any,b:any)=>a.id-b.id;
  const compare=(a:Entry,b:Entry)=>Number(!!b.light.castShadow)-Number(!!a.light.castShadow)||b.score-a.score||a.order-b.order;
  // Keep the strongest ordinary light of each type when they fit. A
  // camera passing a row of point lights must not evict its last spot
  // and rebuild every shader, then reverse that on the following frame.
  function select(cap:number){
    rank.sort(compare);
    if(cap<2)return;
    let available=0;
    kinds.clear();
    for(let i=0;i<rank.length;i++)if(rank[i].shared){
      kinds.add(rank[i].light.constructor);
      if(i<cap)available++;
    }
    if(kinds.size<2||kinds.size>available)return;
    const total=kinds.size;
    kinds.clear();
    const spare:number[]=[];
    for(let i=0;i<cap;i++)if(rank[i].shared){
      const kind=rank[i].light.constructor;
      if(kinds.has(kind))spare.push(i);
      else kinds.add(kind);
    }
    for(let i=cap;i<rank.length&&kinds.size<total;i++){
      const kind=rank[i].light.constructor;
      if(!rank[i].shared||kinds.has(kind))continue;
      const at=spare.pop()!;
      [rank[at],rank[i]]=[rank[i],rank[at]];
      kinds.add(kind);
    }
  }
  return function limit(lights:any[],camera:any,cap:number|undefined,owner:object=lights) {
    if(cap===undefined)return;
    const eye=camera?.matrixWorld?.elements;
    let write=0,n=0;
    for(let i=0;i<lights.length;i++){
      const l=lights[i];
      if(!l.isPointLight&&!l.isSpotLight){lights[write++]=l;continue;}
      if(!cap)continue;
      const shared=ordinary(l);
      // Include zero-intensity lights already present in the scene. Their
      // animation should only change uniforms, even on the first flash.
      const entry=rank[n]??(rank[n]={light:null,shared:false,score:0,order:0});
      const e=l.matrixWorld?.elements;
      let distanceSq=0;
      if(e&&eye){
        const x=e[12]-eye[12],y=e[13]-eye[13],z=e[14]-eye[14];
        distanceSq=x*x+y*y+z*z;
      }
      entry.light=l;
      entry.shared=shared;
      entry.score=Math.abs(l.intensity??1)/(1+distanceSq);
      entry.order=i;
      n++;
    }
    rank.length=n;
    if(n>cap)select(cap);
    let pools=views.get(owner);
    if(pools)for(const pool of pools.values())pool.used=0;
    for(let i=0;i<n;i++){
      const l=rank[i].light;
      rank[i].light=null;
      if(i>=cap)continue;
      if(!rank[i].shared){
        lights[write++]=l;
        continue;
      }
      if(!pools)views.set(owner,pools=new Map());
      const ctor=l.constructor;
      let pool=pools.get(ctor);
      if(!pool)pools.set(ctor,pool={used:0,items:[]});
      const index=pool.used++;
      const slot=pool.items[index]??(pool.items[index]=new ctor());
      copyUniforms(slot,l);
      lights[write++]=slot;
    }
    // Keep the layout on transient gaps. A tightened cap still wins.
    if(pools&&n<cap)for(const {used,items} of pools.values()){
      for(let i=used;i<items.length&&n<cap;i++,n++){
        items[i].intensity=0;
        lights[write++]=items[i];
      }
    }
    lights.length=write;
    // LightsNode.customCacheKey reads the incoming order. Its setup then
    // sorts by ID. Canonicalize the render list before both operations so
    // a different ranking of the same slots only updates uniforms.
    if(pools&&write>1)lights.sort(byId);
  };
}

// The same drawing pipeline builds the compileAsync, capture and display
// lists. Give these passes one slot owner before any warmup can run.
const installed=new WeakSet<object>();
export function installLocalLights(renderer:any,policy:RenderPolicy){
  const pipeline=renderer.drawingPipeline;
  const finish=pipeline?.finishRenderList;
  if(typeof finish!=='function'||installed.has(pipeline)||!policy.levels?.some(s=>s.localLights!==undefined))return;
  installed.add(pipeline);
  const limit=localLightBudget();
  pipeline.finishRenderList=function(list:any){
    const cap=policy.current?.localLights;
    if(cap!==undefined&&list.scene?.isScene&&list.lightsArray&&list.lightsNode&&
       !renderer.xr?.isPresenting&&!list.camera?.isArrayCamera&&!list.scene.overrideMaterial)
      limit(list.lightsArray,list.camera,cap,list.lightsNode);
    return finish.call(this,list);
  };
}
