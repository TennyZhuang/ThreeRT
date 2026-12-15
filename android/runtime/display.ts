import {installCandyLighting} from './candy.ts';
import {directOutput} from '../../raster/js/output.ts';
import {installStableShadows} from './stable-shadows.ts';
import {installUnshadowedKeys} from './shadow-keys.ts';
import {installRideGeometry} from './ride-geometry.ts';
import {installDerby} from './derby.ts';
import {installGrain} from './grain.ts';
import {ridingDetail} from './riding.ts';
import {simplifySurface} from './surface.ts';
import {installBatches} from './batches.ts';
import {installLOD} from './lod.ts';
import {installViewport} from './scaler.ts';

// Only for titles which redraw their whole output every frame. A resolve texture
// holds the result. No subsequent pass needs to reload the multisample storage.
function discardResolvedSamples(renderer:any){
  const target=renderer._getFrameBufferTarget;
  if(typeof target!=='function'||renderer.samples<2)return;
  renderer._getFrameBufferTarget=function(){
    const t=target.call(this);
    if(t?.isPostProcessingRenderTarget&&this.autoClear&&!this.getOutputRenderTarget()){
      if(this.autoClearColor)t.storeMultisampledColorBuffer=false;
      if(this.autoClearDepth)t.storeMultisampledDepthBuffer=false;
      if(this.autoClearStencil)t.storeMultisampledStencilBuffer=false;
    }
    return t;
  };
}

// In the pinned mobile revisions the display pass always clears depth and
// is the last user of that texture. Adreno can leave it in tile memory.
// Leave offscreen targets, viewport/scissor composites and loads unchanged.
export function discardDisplayDepth(renderer:any){
  const backend=renderer.backend;
  const get=backend._getDefaultRenderPassDescriptor;
  if(!get||!renderer.depth||renderer.stencil)return;
  const begin=backend.beginRender;
  const installed=new WeakSet();
  let eligible=false;
  backend.beginRender=function(ctx:any){
    eligible=ctx.textures===null && ctx.clearDepth && !ctx.scissor && !ctx.viewport &&
      !ctx.renderTarget && !ctx.occlusionQueryCount && !ctx.camera?.isArrayCamera;
    try{return begin.call(this,ctx);}
    finally{eligible=false;}
  };
  backend._getDefaultRenderPassDescriptor=function(){
    const descriptor=get.call(this);
    const ds=descriptor.depthStencilAttachment;
    if(ds && !installed.has(ds)){
      installed.add(ds);
      let op=ds.depthStoreOp;
      Object.defineProperty(ds,'depthStoreOp',{
        enumerable:true,configurable:true,
        get:()=>eligible && ds.depthLoadOp==='clear' && !ds.depthReadOnly?'discard':op,
        set:value=>{op=value;}
      });
    }
    return descriptor;
  };
}

// R187 uses 5 rotated, hardware-filtered depth comparisons in its standard PCF.
// The mobile TSL graph uses a single nearest depth test and caps the
// shadow atlas. Apply once to each new scene, before shadow textures are built.
function mobileShadows(renderer:any,small:boolean){
  const seen=new WeakSet<any>();
  const sun=new WeakMap<any,{map:any,tick:number}>();
  const dir=new WeakMap<any,{maps:any[],frame:number}>();
  for(const fn of ['compileAsync','render']){
    const next=renderer[fn];
    renderer[fn]=function(scene:any,...args:any[]){
      if(scene?.isScene&&!seen.has(scene)) {
        seen.add(scene);
        this.shadowMap.type=0;
        const directional:any[]=[];
        scene.traverse((obj:any)=>{
          const s=obj.isLight&&obj.shadow;
          if(!s||s.map)return;
          const limit=small&&(obj.isSunLight||obj.isDirectionalLight)?512:1024;
          if(s.mapSize.width>limit)s.mapSize.set(limit,Math.max(1,Math.round(s.mapSize.height*limit/s.mapSize.width)));
          if(small&&obj.isSunLight&&s.autoUpdate){
            sun.set(scene,{map:s,tick:-Infinity});
            s.autoUpdate=false;
            s.needsUpdate=true;
          }else if(small&&obj.isDirectionalLight&&obj.castShadow&&s.autoUpdate){
            directional.push(s);
            s.autoUpdate=false;
            s.needsUpdate=true;
          }
        });
        if(directional.length)dir.set(scene,{maps:directional,frame:0});
      }
      if(fn==='render'){
        const light=sun.get(scene);
        if(light){
          const t=performance.now();
          if(t-light.tick>=84){light.tick=t;light.map.needsUpdate=true;}
        }
        const d=dir.get(scene);
        if(d&&((d.frame++&1)===0)){
          for(let i=0;i<d.maps.length;i++)d.maps[i].needsUpdate=true;
        }
      }
      return next.call(this,scene,...args);
    };
  }
}

export function configureDisplay(renderer:any) {
  const boot=(globalThis as any).__boot;
  if(!boot)return;
  installViewport(renderer,boot);
  installLOD(renderer,boot);
  installRideGeometry(renderer,boot);
  installBatches(renderer,boot);
  installGrain(renderer,boot);
  simplifySurface(renderer,boot);
  ridingDetail(renderer,boot);
  installStableShadows(renderer,boot);
  installUnshadowedKeys(renderer,boot);
  if(boot.preset==='mobile'||boot.preset==='rapid'){
    if(boot.tune!=='stock')discardDisplayDepth(renderer);
    renderer._samples=0;
    directOutput(renderer);
    mobileShadows(renderer,boot.preset==='rapid');
    installDerby(renderer,boot);
    installCandyLighting(renderer,boot);
  }
  if(boot.tune!=='stock' && ['snowball','candy'].includes(boot.game?.trial)){
    discardResolvedSamples(renderer);
  }
  if(boot.diagnostic){
    const report=(message:any)=>(globalThis as any).__androidPost(JSON.stringify({type:'diagnostic',...message}));
    report({msaa:renderer.samples,output:renderer._outputBufferType,preset:boot.preset,fixed:boot.fixed});
    const init=renderer.init.bind(renderer);
    let listening=false;
    renderer.init=function(){
      const job=init();
      if(!listening){
        listening=true;
        job.then(()=>{
          let left=5;
          renderer.backend.device?.addEventListener('uncapturederror',(e:any)=>{
            if(left-->0)report({gpuError:String(e.error?.message??e.error).slice(0,350)});
          });
        }).catch((error:unknown)=>report({initError:String(error)}));
      }
      return job;
    };
  }
}
