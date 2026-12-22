// The page's side of the compatibility report (docs/DIAGNOSTICS.md): it watches what the game asks of the runtime and
// what it gets, and posts {type:"compatibility", …} to the shell when that changes, before a failure, and when the
// shell asks ({type:"compatibility"}). The shell keeps the last one on the device. Nothing here goes to a network.
//
// Only a session whose shell passes `boot.client` reports: the library's own page and a packaged app do not.
import {sessionBoot} from './launch.ts';
import {supportsRayQueries} from '../../webgpu/js/admission.ts';
import {buildReport, type Facts, type Gpu, type GpuError, type Problem, type Rays} from './compatibility.ts';

declare const __THREERT_COMMIT__:string;
const g=globalThis as any;
const PROBLEMS=40, REQUESTS=8;
// APIs a browser game may expect. Presence only: what the report lists as missing explains a "not defined" error.
const WEB_APIS=[
  'fetch','WebSocket','WebAssembly','Worker','SharedWorker','SharedArrayBuffer','OffscreenCanvas','createImageBitmap','ImageDecoder',
  'WebGLRenderingContext','WebGL2RenderingContext','AudioContext','AudioWorkletNode','SpeechSynthesis','indexedDB','localStorage','caches',
  'BroadcastChannel','RTCPeerConnection','WebTransport','VideoDecoder','VideoEncoder','MediaRecorder','ResizeObserver','IntersectionObserver',
  'customElements','CompressionStream','DecompressionStream','FontFace','navigator.xr','navigator.mediaDevices','navigator.clipboard','crypto.subtle',
];

export function installReport() {
  const boot=sessionBoot, client=boot?.client, post=g.__androidPost;
  if(!client||typeof post!=='function')return;
  const opened=Date.now(), problems:Problem[]=[], requests:Facts['requests']=[], gpuErrors:GpuError[]=[];
  let device:Facts['device'], ready=false, failure:string|undefined, fps:number|undefined, dropped=0, sampling=false;
  const seconds=()=>(Date.now()-opened)/1000;
  // One fact the page cannot give must not lose the others.
  const attempt=<T>(read:()=>T)=>{try{return read();}catch{return undefined;}};

  function gpu():Gpu|null {
    const native=g.__native?.gpu;
    const info=attempt(()=>JSON.parse(native?.info?.()??'null'));
    if(!info)return null;
    return {name:info.info?.device??'',vendor:info.info?.vendor,backend:info.info?.architecture,features:info.features??[],limits:info.limits??{},
      rayQueries:typeof native.createRayScene==='function',rayLibrary:supportsRayQueries(native),software:info.info?.isFallbackAdapter||undefined};
  }
  function rays():Rays|undefined {
    if(boot.game?.renderer!=='hybrid')return;
    const rt=g.__threeRTHybrid, wanted=g.__rayTracingWanted??boot.rayTracing!==false;
    if(!rt)return {wanted,error:g.__hybridError};
    // The pass knows the device once the renderer is initialized (dom.ts).
    if(g.__threeRTRenderer?.initialized===false)return {wanted};
    const out:Rays={wanted,available:!!rt.available,enabled:!!rt.enabled};
    try {
      const s=rt.stats;
      if(s)Object.assign(out,{active:s.active,rasterReason:s.rasterReason,denoiser:s.denoiser,upscaler:s.upscaler,reconstructionFallback:s.reconstructionFallback,
        size:s.renderWidth?`${s.renderWidth} × ${s.renderHeight}`:undefined,skippedMeshes:s.skippedMeshes,fallbackMaterials:s.fallbackMaterials});
    } catch(error){out.error=String(error);}
    return out;
  }
  const has=(path:string)=>attempt(()=>path.split('.').reduce((o:any,k)=>o?.[k],g))!=null;
  function facts():Facts {
    const project=boot.package??{}, surface=attempt(()=>{
      // The first read of its width sizes the canvas, which is the game's to do.
      const canvas=ready&&g.__threertGpuCanvas;
      return canvas?.width?{width:canvas.width,height:canvas.height,pixelRatio:g.devicePixelRatio}:undefined;
    });
    return {
      time:new Date().toISOString(),seconds:seconds(),state:failure?'stopped':ready?'running':'starting',
      client,project:{id:boot.game?.id??boot.game?.slug,title:boot.game?.title??boot.title,renderer:boot.game?.renderer,...project,hybrid:undefined,hybridV2:undefined} as Facts['project'],
      input:boot.input&&{title:boot.game?.input,capabilities:boot.input.capabilities??[],mode:boot.input.mode,scheme:boot.input.scheme},
      runtime:{api:g.ThreeRT.version,commit:typeof __THREERT_COMMIT__==='string'&&__THREERT_COMMIT__||undefined,three:g.THREE?.REVISION,pageThree:g.THREE?undefined:g.__THREE__},
      capabilities:g.ThreeRT.capabilities,gpu:gpu(),device,requests,rays:rays(),settings:boot.game?.renderer==='hybrid'?g.__hybridSettings:undefined,
      surface,fps,graphics:boot.adaptive?[boot.quality,boot.preset].filter(Boolean).join(' · '):undefined,
      web:{present:WEB_APIS.filter(has),missing:WEB_APIS.filter(x=>!has(x))},
      problems,...(dropped?{dropped}:{}),...(gpuErrors.length?{gpuErrors}:{}),failure,
    };
  }
  // A report must never be what stops a game.
  function send(asked=false) {
    try{post(JSON.stringify({type:'compatibility',asked,...buildReport(facts())}));}
    catch(error){try{warn('Compatibility report failed: '+String(error));}catch{}}
  }
  let due=0, timer:unknown;
  function soon(ms:number) {
    const at=Date.now()+ms;
    if(timer!==undefined&&due<=at)return;
    clearTimeout(timer as number);
    due=at;
    timer=setTimeout(()=>{timer=undefined;send();},ms);
  }
  /** Counts a second of frames. Only while someone looks at the report, and once per session: a paused page must stay idle. */
  function sample(done:()=>void) {
    if(sampling||boot.benchmark||typeof g.requestAnimationFrame!=='function')return;
    sampling=true;
    let first=0,frames=0;
    const frame=(t:number)=>{
      first||=t;
      if(t-first>=1000){fps=frames*1000/(t-first);sampling=false;done();return;}
      frames++;
      g.requestAnimationFrame(frame);
    };
    g.requestAnimationFrame(frame);
  }

  const warn=g.console.warn.bind(g.console), line=(s:string)=>s.replace(/\s+/g,' ').trim().slice(0,500);
  function problem(level:'warn'|'error',args:unknown[]) {
    let message='';
    try{message=line(args.map(a=>a instanceof Error?`${a.name}: ${a.message}`:typeof a==='object'&&a?JSON.stringify(a)??'':String(a)).join(' '));}catch{message='(unreadable)';}
    if(!message)return;
    const same=problems.find(p=>p.message===message&&p.level===level);
    if(same){same.count++;return;}
    if(problems.length>=PROBLEMS){dropped++;return;}
    problems.push({level,message,count:1,at:seconds()});
    soon(2000);
  }
  for(const level of ['warn','error'] as const) {
    const original=g.console[level];
    g.console[level]=(...args:unknown[])=>{original.apply(g.console,args);problem(level,args);};
  }

  // A failure stops the page as soon as the shell hears of it, so the report goes first.
  g.__androidPost=(message:string)=>{
    if(!failure&&typeof message==='string'&&message.startsWith('{"type":"error"')) {
      try{failure=JSON.parse(message).message;}catch{}
      failure||='The game stopped.';
      send();
    }
    return post(message);
  };

  // What the game asks of the capability system, whoever asks: the check in its package, the hosted player's, or the game.
  const rt=g.ThreeRT, resolve=rt.resolveRenderer;
  rt.resolveRenderer=(preference?:any)=>{
    const note=(renderer?:string,error?:string)=>{
      if(!preference)return;
      const key=JSON.stringify(preference), old=requests.findIndex(r=>JSON.stringify(r.preference)===key);
      if(old>=0)requests.splice(old,1);
      requests.push({preference:JSON.parse(key),renderer,error});
      if(requests.length>REQUESTS)requests.shift();
    };
    try{const match=resolve(preference);note(match.descriptor.id);return match;}
    catch(error){note(undefined,(error as Error).message);throw error;}
  };
  const adapter=g.GPUAdapter?.prototype, requestDevice=adapter?.requestDevice;
  if(requestDevice)adapter.requestDevice=function(desc?:any){
    const asked={requiredFeatures:[...(desc?.requiredFeatures??[])].map(String),requiredLimits:{...(desc?.requiredLimits??{})}};
    const made=requestDevice.call(this,desc);
    made.then((gpuDevice:any)=>{device=asked;attempt(()=>watch(gpuDevice));running();},(error:unknown)=>{device={...asked,error:String((error as Error)?.message??error)};soon(0);});
    return made;
  };
  // Beside the game's own listener. One that handles these itself would leave no message in the console.
  function watch(gpuDevice:any) {
    gpuDevice.addEventListener('uncapturederror',(event:any)=>{
      const name=String(event.error?.constructor?.name), message=line(String(event.error?.message??''));
      const kind=name==='GPUOutOfMemoryError'?'out-of-memory':name==='GPUInternalError'?'internal':'validation';
      const same=gpuErrors.find(e=>e.kind===kind);
      if(same){same.count++;return;}
      gpuErrors.push({kind,count:1,message});
      soon(500);
    });
  }
  function running() {
    if(ready)return;
    ready=true;
    // The first view, then the settled one with a frame rate.
    soon(500);
    if(!boot.benchmark)setTimeout(()=>sample(()=>send()),12000);
  }

  g.__compatibility={
    /** The renderer is up, or ray tracing changed. */
    changed(){running();soon(500);},
    /** The shell's {type:"compatibility"}: now, and again with a measured frame rate. */
    ask(){send(true);sample(()=>send(true));},
  };
  send();
}
