// Choose the presentation path from the workload, before r187 eagerly compiles
// shadow, velocity and effect variants. A profile may tighten the limits, but
// is never required to recognize a heavy scene.
import {renderPolicy} from './policy.ts';
import {installTransforms} from './transforms.ts';
import {scenePressure} from './pressure.ts';
import {prepareDraws} from './draw-budget.ts';

export interface DrawLimits {
  detailPixels:number;
  instancePixels:number;
  reflectionHz:number;
  probeHz:number;
  localLights:number;
  particleLayers:number;
  skipDenseVolumes?:boolean;
  omitDecorations?:readonly string[];
}
export const defaults:DrawLimits={
  detailPixels:6,instancePixels:10,reflectionHz:1,probeHz:0,localLights:1,particleLayers:2
};

export function singleView(pass:any,renderer:any){
  if(!pass?.isPassNode||pass.scope!=='color'||!pass.scene?.isScene||
     !pass.camera?.isPerspectiveCamera||pass.camera.isArrayCamera||
     pass._layers||pass._viewport||pass._scissor||pass.overrideMaterial||pass.scene.overrideMaterial||
     pass.opaque===false||pass.transparent===false||pass.contextNode||
     renderer.autoClear===false||renderer.xr?.isPresenting||renderer.getOutputRenderTarget?.())return false;
  const outputs=pass._mrt?.outputNodes;
  return !!outputs?.output&&!!outputs.velocity&&Object.keys(outputs).every(
    name=>['output','normal','velocity','depth'].includes(name));
}

// Creation order alone cannot identify the input of a postprocessing graph.
// Follow r187's public node edges, including pass texture references. Opaque
// closures and unusually deep or unrelated graphs keep the publisher path.
export function usesPass(output:any,pass:any){
  const stack=[output],seen=new Set<any>();
  while(stack.length&&seen.size<2048){
    const node=stack.pop();
    if(!node||seen.has(node))continue;
    if(node===pass||node.passNode===pass)return true;
    seen.add(node);
    if(node.isNode&&typeof node.getChildren==='function'){
      for(const child of node.getChildren())stack.push(child);
    }
  }
  return false;
}

export function workload(scene:any){
  let triangles=0,draws=0,lights=0;
  scene.traverse((o:any)=>{
    if(o.isLight)lights++;
    if(!o.isMesh||!o.geometry)return;
    const g=o.geometry;
    const vertices=g.index?.count??g.attributes?.position?.count??0;
    const size=Math.min(vertices,g.drawRange?.count??Infinity);
    triangles+=Math.floor(size/3)*(o.isInstancedMesh?o.count:1);
    draws++;
  });
  return {triangles,draws,lights,heavy:triangles>=500000||triangles>=150000&&draws>=100};
}

const active=new WeakSet<object>();
export const reducedLighting=(renderer:object)=>active.has(renderer);

// A scene environment is not sampled by the reduced lighting model. Keep
// the first complete probe for explicit users, avoid baking all six faces and
// GGX mip levels again when the app refreshes that exact destination.
const environments=new WeakMap<object,()=>any>();
const frozenProbes=new WeakMap<object,(texture:object)=>boolean>();
const filtered=new WeakMap<object,{source:object;renderer:object}>();
export function installEnvironment(generator:any){
  const capture=generator.fromScene;
  const sources=new WeakMap<object,object>();
  generator.fromScene=function(scene:any,...args:any[]){
    const dest=args[3]?.renderTarget;
    if(dest?.texture?.isPMREMTexture&&sources.get(dest)===scene&&
       environments.get(this._renderer)?.()===dest.texture)return dest;
    const result=capture.call(this,scene,...args);
    if(result?.texture?.isPMREMTexture&&sources.get(result)!==scene){
      sources.set(result,scene);
      result.addEventListener?.('dispose',()=>sources.delete(result));
    }
    return result;
  };
  const prefilter=generator.fromCubemap;
  if(!prefilter)return;
  generator.fromCubemap=function(cube:any,dest?:any){
    // CubeCamera can signal a fresh PMREM version even when all its
    // renders were skipped. Check the actual source/destination pair,
    // including when a newly-visible material constructs its own node.
    const prior=filtered.get(dest);
    if(prior&&prior.source===cube&&prior.renderer===this._renderer&&
       frozenProbes.get(this._renderer)?.(cube))return dest;
    const result=prefilter.call(this,cube,dest);
    if(result&&cube?.isRenderTargetTexture&&cube.isCubeTexture){
      if(!filtered.has(result))result.addEventListener?.('dispose',()=>filtered.delete(result));
      filtered.set(result,{source:cube,renderer:this._renderer});
    }else if(result)filtered.delete(result);
    return result;
  };
}

// Only the display pass and its optional environment captures participate.
// A texture used by an arbitrary second camera, a readback, XR or a composite
// of multiple views remains under the control of the source renderer.
export function budgetPipeline(pipeline:any,pass:any,boot:any,log:(data:object)=>void,live:()=>boolean){
  const renderer=pipeline.renderer;
  if(!renderer||!renderer.shadowMap||typeof renderer.compileAsync!=='function')return;
  const policy=renderPolicy(boot);
  const {limits,observe}=scenePressure(policy.drawLimits??defaults,boot.targetFps);
  let selected:any,frame=0,now=0,inside=0,primary=false;
  let checked:any,output:any,skip=0;
  function eligible(){
    if(!live()||!singleView(pass,renderer))return false;
    if(output&&pipeline.outputNode===output)return true;
    if(!usesPass(pipeline.outputNode,pass))return false;
    output=pipeline.outputNode;
    return true;
  }
  let filter:ReturnType<typeof prepareDraws>;
  function select(s:any){
    if(pass.scene!==s||!eligible())return false;
    if(s===selected)return true;
    if(s===checked&&skip>0){skip--;return false;}
    checked=s;
    const load=workload(s);
    if(!load.heavy){skip=29;return false;}
    selected=s;
    environments.set(renderer,()=>pass.scene===selected&&eligible()?selected.environment:undefined);
    frozenProbes.set(renderer,texture=>!limits.probeHz&&frozen.has(texture)&&pass.scene===selected&&eligible());
    installTransforms(Object.getPrototypeOf(s),boot);
    filter??=prepareDraws(renderer,limits,policy.material);
    log({mode:'single-view',...load,limits});
    return true;
  }
  const compile=renderer.compileAsync;
  renderer.compileAsync=function(scene:any,camera:any,...args:any[]){
    if(scene===pass.scene&&camera===pass.camera&&(!this.getRenderTarget()||this.getRenderTarget()===pass.renderTarget)){
      // A new RenderPipeline starts with a constant output. Skip redundant
      // prewarming of that temporary graph, but never replace its render
      // until the actual output links to the scene pass.
      if(select(scene)||pipeline.outputNode?.type==='ConstNode'&&live()&&singleView(pass,this)&&workload(scene).heavy)
        return Promise.resolve();
    }
    return compile.call(this,scene,camera,...args);
  };
  const probes=new WeakMap<object,Float64Array>();
  const render=renderer.render;
  const before=new WeakMap<object,number>();
  const frozen=new WeakSet<object>();
  let installed=false;
  function limitUpdates(){
    const nodeFrame=renderer._nodes?.nodeFrame;
    if(installed||!nodeFrame?.updateBeforeNode)return;
    installed=true;
    const update=nodeFrame.updateBeforeNode;
    nodeFrame.updateBeforeNode=function(n:any){
      if(inside){
        if(n.type==='ReflectorBaseNode'&&!n.depth&&n.textureNode){
          const last=before.get(n);
          if(last!==undefined&&(!limits.reflectionHz||now-last<1000/limits.reflectionHz))return;
          before.set(n,now);
          const resolution=n.resolutionScale;
          n.resolutionScale=Math.min(resolution,.25);
          try{return update.call(this,n);}finally{n.resolutionScale=resolution;}
        }
      }
      return update.call(this,n);
    };
  }
  renderer.render=function(scene:any,camera:any){
    if(!selected||scene!==selected||pass.scene!==selected||!eligible())return render.call(this,scene,camera);
    const target=this.getRenderTarget();
    const cube=target?.texture?.isCubeTexture&&camera!==pass.camera;
    if(cube){
      const face=this.getActiveCubeFace();
      let times=probes.get(target);
      if(!times){
        times=new Float64Array(6).fill(-Infinity);
        probes.set(target,times);
        const texture=target.texture;
        target.addEventListener?.('dispose',()=>{probes.delete(target);frozen.delete(texture);});
      }
      if(times[face]!==-Infinity&&(!limits.probeHz||now-times[face]<1000/limits.probeHz)){
        if(!limits.probeHz&&!times.includes(-Infinity))frozen.add(target.texture);
        return;
      }
      frozen.delete(target.texture);
      times[face]=now;
    }else if(!inside&&(!primary||camera!==pass.camera||target))return render.call(this,scene,camera);
    const root=!inside;
    const shadow=this.shadowMap,enabled=shadow.enabled,env=scene.environment,exposure=this.toneMappingExposure;
    inside++;
    try{
      if(root){
        active.add(this);
        shadow.enabled=false;
        scene.environment=null;
        this.toneMappingExposure=exposure*1.18;
        limitUpdates();
        filter.enter(scene,camera,frame,!!cube);
      }
      return render.call(this,scene,camera);
    }
    finally{
      inside--;
      if(root){
        active.delete(this);
        shadow.enabled=enabled;
        this.toneMappingExposure=exposure;
        scene.environment=env;
        filter.exit();
      }
    }
  };
  const original=pipeline.render;
  pipeline.render=function(...args:any[]){
    if(this.renderer!==renderer||renderer.getRenderTarget()||!select(pass.scene))
      return original.apply(this,args);
    now=performance.now();
    const step=observe(now);
    if(step!==undefined)log({mode:'detail',step,limits});
    frame++;
    primary=true;
    try{return renderer.render(pass.scene,pass.camera);}
    finally{primary=false;}
  };
}
