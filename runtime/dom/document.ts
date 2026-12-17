// DOM surface for the JS realm. Three.js still owns its scene and materials.
// HTML writes are mirrored as presentation data. GPU commands never cross a WebView.
import { OverlayChanges } from './changes.ts';
import { CanvasPreviews, widgetPixels } from './previews.ts';
import { installTouch } from './touch.ts';
import { pick, PRESS_EVENTS } from './hit.ts';
import { DOMParser } from 'linkedom';
import { textBox, canvasMeasure, approximate, FontCalibration } from './text-box.ts';
const g=globalThis as any;
const set=(o:any,k:string,d:{get?:(this:any)=>any;set?:(this:any,value:any)=>void;value?:any})=>Object.defineProperty(o,k,{configurable:true,...d});
const rect=(x:number,y:number,width:number,height:number)=>({x,y,width,height,top:y,left:x,right:x+width,bottom:y+height});

// Linkedom constructs an entire parser document on every innerHTML write.
// For a repeated literal name and class-only badge, retain a private copy of
// the parser's output. Replacing with fresh nodes preserves retained guest
// references, event listeners and mutation records even for identical text.
function cacheLabels(doc:Document,element:any){
  const descriptor=Object.getOwnPropertyDescriptor(element,'innerHTML');
  if(!descriptor?.configurable||!descriptor.set)return;
  const parse=descriptor.set,replace=element.replaceChildren;
  const previous=new WeakMap<Element,{source:string,prefix:Node,badge:Node}>();
  const literal=/^([^<>&\0\r\n]+)<span class=(["'])([\w -]+)\2>([^<>&\0\r\n]*)<\/span>$/;
  Object.defineProperty(element,'innerHTML',{...descriptor,set(this:Element,value:string){
    if(this.ownerDocument!==doc||this.localName!=='div'||this.replaceChildren!==replace||
        typeof value!=='string'||value.length>384)return parse.call(this,value);
    const entry=previous.get(this);
    if(entry?.source===value){
      this.replaceChildren(entry.prefix.cloneNode(),entry.badge.cloneNode(true));
      return;
    }
    parse.call(this,value);
    const text=this.firstChild,badge=this.lastElementChild,match=literal.exec(value);
    if(match&&text?.nodeType===3&&text.nodeValue===match[1]&&text.nextSibling===badge&&
       badge?.nodeName==='SPAN'&&!badge.nextSibling&&!badge.childElementCount&&badge.attributes.length===1&&
       badge.getAttribute('class')===match[3]&&badge.textContent===match[4])
      previous.set(this,{source:value,prefix:text.cloneNode(),badge:badge.cloneNode(true)});
  }});
}

interface DocumentHost {
  surfaces: typeof import('../js/shared/surfaces.ts').surfaces;
  post(message:object):void;
  optimize?:boolean;
  // The desktop renderer explicitly adopts a canvas. Other WebGPU canvases
  // remain offscreen even when created before the renderer.
  desktop?:boolean;
}

export function installDocument(html:string, {surfaces,post,optimize,desktop}:DocumentHost) {
  if(!g.requestIdleCallback) {
    let lastRafAt=0;
    const origRaf=g.requestAnimationFrame;
    if(typeof origRaf==='function'){
      g.requestAnimationFrame=function(cb:FrameRequestCallback){
        return origRaf.call(g,(t:number)=>{lastRafAt=performance.now();return cb(t);});
      };
    }
    let nextIdleId=1;
    const idleTimers=new Map<number,any>();
    g.requestIdleCallback=function(cb:(deadline:{didTimeout:boolean;timeRemaining:()=>number})=>void,opts?:{timeout?:number}){
      const id=nextIdleId++;
      const created=performance.now();
      const maxWait=typeof opts?.timeout==='number'&&opts.timeout>0?opts.timeout:2500;
      const poll=()=>{
        const now=performance.now();
        const sinceRaf=now-lastRafAt;
        const timedOut=now-created>=maxWait;
        if(sinceRaf<48&&!timedOut){
          idleTimers.set(id,setTimeout(poll,Math.min(120,Math.max(32,maxWait-(now-created)))));
          return;
        }
        idleTimers.delete(id);
        const budget=timedOut&&sinceRaf<48?2:Math.min(16,Math.max(4,sinceRaf-16));
        const start=now;
        cb({didTimeout:timedOut,timeRemaining:()=>Math.max(0,budget-(performance.now()-start))});
      };
      idleTimers.set(id,setTimeout(poll,32));
      return id;
    };
    g.cancelIdleCallback=function(id:number){
      const t=idleTimers.get(id);
      if(t!==undefined){clearTimeout(t);idleTimers.delete(id);}
    };
  }
  if(!g.MessageChannel) {
    class Port extends EventTarget {
      peer?:Port;
      onmessage:((e:MessageEvent)=>void)|null=null;
      postMessage(value:unknown) {
        if(!this.peer)return;
        const data=structuredClone(value);
        setTimeout(()=>{
          if(!this.peer)return;
          const event=new MessageEvent('message',{data});
          this.peer.dispatchEvent(event);
          this.peer.onmessage?.(event);
        },0);
      }
      close(){if(this.peer)this.peer.peer=undefined;this.peer=undefined;}
      start(){}
    }
    g.MessagePort=Port;
    g.MessageChannel=class {
      port1=new Port();port2=new Port();
      constructor(){this.port1.peer=this.port2;this.port2.peer=this.port1;}
    };
  }
  if(!g.BroadcastChannel) {
    const channels=new Map<string,Set<any>>();
    g.BroadcastChannel=class extends EventTarget {
      name:string; onmessage:((e:MessageEvent)=>void)|null=null; closed=false;
      constructor(name:string){
        super(); this.name=String(name);
        let group=channels.get(this.name);
        if(!group)channels.set(this.name,group=new Set());
        group.add(this);
      }
      postMessage(value:unknown){
        if(this.closed)return;
        const data=structuredClone(value),peers=Array.from(channels.get(this.name)??[]);
        setTimeout(()=>{
          for(const peer of peers){
            if(peer===this||peer.closed)continue;
            const ev=new MessageEvent('message',{data});
            peer.dispatchEvent(ev); peer.onmessage?.(ev);
          }
        },0);
      }
      close(){this.closed=true;channels.get(this.name)?.delete(this);}
    };
  }
  const rawHudBlobs=new Map<string,any>();
  const pendingHudBlobs=new Set<string>();
  const blobDataUrls=new Map<string,string>();
  let onBlobDataReady:(()=>void)|null=null;
  if(g.URL?.createObjectURL&&!g.URL.createObjectURL.__trtHud){
    const origCreate=g.URL.createObjectURL.bind(g.URL);
    const origRevoke=g.URL.revokeObjectURL?.bind(g.URL);
    const wrappedCreate=function(blob:any){
      const u=origCreate(blob);
      if(blob&&typeof blob.type==='string'&&blob.type.startsWith('image/')&&
         (typeof blob.size!=='number'||blob.size<=512*1024)&&
         typeof blob.arrayBuffer==='function'&&typeof g.btoa==='function'){
        rawHudBlobs.set(u,blob);
      }
      return u;
    };
    (wrappedCreate as any).__trtHud=true;
    g.URL.createObjectURL=wrappedCreate;
    if(origRevoke)g.URL.revokeObjectURL=(u:string)=>{
      const k=String(u);
      rawHudBlobs.delete(k);pendingHudBlobs.delete(k);blobDataUrls.delete(k);
      return origRevoke(u);
    };
  }
  const ensureHudBlob=(u:string)=>{
    const ready=blobDataUrls.get(u);
    if(ready)return ready;
    const blob=rawHudBlobs.get(u);
    if(blob&&!pendingHudBlobs.has(u)){
      pendingHudBlobs.add(u);
      blob.arrayBuffer().then((buf:ArrayBuffer)=>{
        pendingHudBlobs.delete(u);
        if(!rawHudBlobs.has(u))return;
        rawHudBlobs.delete(u);
        if(buf.byteLength>512*1024)return;
        const bytes=new Uint8Array(buf);
        let bin='';
        for(let i=0;i<bytes.length;i+=8192)bin+=String.fromCharCode(...bytes.subarray(i,i+8192));
        if(blobDataUrls.size>=128){const first=blobDataUrls.keys().next().value;if(first)blobDataUrls.delete(first);}
        blobDataUrls.set(u,`data:${blob.type};base64,${g.btoa(bin)}`);
        onBlobDataReady?.();
      }).catch(()=>{pendingHudBlobs.delete(u);});
    }
    return u;
  };
  const stripHugeDataUrls=(s:string)=>s.length>262144&&s.includes('data:image/')
    ?s.replace(/url\((["']?)data:image\/[^"')\s]{196608,}\1\)/g,'none'):s;
  const rewriteHudBlobs=(s:string)=>{
    const out=(blobDataUrls.size||rawHudBlobs.size)&&s.includes('blob:')
      ?s.replace(/blob:https?:\/\/[^"')\s]+/g,ensureHudBlob):s;
    return stripHugeDataUrls(out);
  };
  const doc:any=new DOMParser().parseFromString(html,'text/html');
  const view=doc.defaultView;
  const constructors=['HTMLCanvasElement','HTMLImageElement','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLOptionElement','HTMLFormElement','HTMLButtonElement','HTMLLinkElement','HTMLStyleElement','HTMLSpanElement','HTMLParagraphElement','HTMLLabelElement','HTMLHeadingElement','HTMLUListElement','HTMLOListElement','HTMLLIElement','HTMLTableElement','HTMLTableRowElement','HTMLTableCellElement','HTMLIFrameElement','HTMLScriptElement','HTMLAudioElement','HTMLVideoElement','HTMLMediaElement','HTMLAnchorElement','HTMLDivElement','Element','Node','SVGElement','MutationObserver','DOMParser','Document','DocumentFragment','CharacterData','Text','Comment','XMLSerializer'];
  for(const name of constructors) if(view[name])g[name]=view[name];
  g.document=doc;
  set(doc,'defaultView',{value:g});
  set(doc,'baseURI',{value:g.location.href});
  set(doc,'URL',{value:g.location.href});
  set(doc,'location',{value:g.location});
  // The page's fonts load in the HUD WebView, so loading is done from the start
  // here. `loadingdone` fires again when the WebView's widths for a face arrive
  // (text-box.ts), as when a web font finishes in a browser: pages that size
  // labels from measured text lay them out again.
  const fontListeners=new Map<string,Set<any>>();
  const fonts:any={status:'loaded',size:0,check:()=>true,load:async()=>[],add(){return fonts;},delete:()=>false,
    clear(){},has:()=>false,forEach(){},onloading:null,onloadingdone:null,onloadingerror:null,
    addEventListener(type:string,cb:any){
      if(!cb)return;
      let set=fontListeners.get(type);
      if(!set)fontListeners.set(type,set=new Set());
      set.add(cb);
    },
    removeEventListener(type:string,cb:any){fontListeners.get(type)?.delete(cb);},
    dispatchEvent(event:any){
      const on=fonts['on'+event.type];
      for(const cb of [...(fontListeners.get(event.type)??[]),...(typeof on==='function'?[on]:[])]){
        try{typeof cb==='function'?cb.call(fonts,event):cb.handleEvent?.(event);}catch(err){console.error(err);}
      }
      return true;
    }};
  fonts.ready=Promise.resolve(fonts);
  Object.assign(doc,{readyState:'interactive',visibilityState:'visible',hidden:false,hasFocus:()=>true,fonts,
    exitFullscreen:async()=>{doc.fullscreenElement=null;}});
  g.visualViewport=Object.assign(new EventTarget(),{width:innerWidth,height:innerHeight,scale:1,offsetLeft:0,offsetTop:0});
  g.getComputedStyle=(el:any)=>new Proxy(el.style,{get(s,key){if(key==="getPropertyValue")return (k:string)=>s.getPropertyValue(k)??"";return Reflect.get(s,key)||({display:'block',visibility:'visible',opacity:'1',pointerEvents:'auto'} as any)[key]||'';}});
  g.CSS={supports:()=>false,escape:(v:string)=>String(v).replace(/[^\w-]/g,'\\$&')};
  const resizeObservers=new Set<{ro:any;cb:Function;targets:Map<any,{w:number;h:number}>}>();
  g.ResizeObserver=class {
    cb:Function;
    entry:{ro:any;cb:Function;targets:Map<any,{w:number;h:number}>};
    constructor(cb:Function){
      this.cb=cb;
      this.entry={ro:this,cb,targets:new Map()};
      resizeObservers.add(this.entry);
    }
    observe(target:any){
      if(!target)return;
      this.entry.targets.set(target,{w:-1,h:-1});
      queueMicrotask(()=>{
        if(!this.entry.targets.has(target))return;
        const r=target.getBoundingClientRect();
        this.entry.targets.set(target,{w:r.width,h:r.height});
        this.cb([{target,contentRect:r}],this);
      });
    }
    unobserve(target:any){this.entry.targets.delete(target);}
    disconnect(){this.entry.targets.clear();resizeObservers.delete(this.entry);}
  };
  g.IntersectionObserver=class extends g.ResizeObserver {
    observe(target:any){queueMicrotask(()=>this.cb([{target,isIntersecting:true,intersectionRatio:1}],this));}
  };
  const nodeProto=Object.getPrototypeOf(Object.getPrototypeOf(doc.createTextNode('')));
  // Linkedom facades don't expose the internal Node prototype on every platform.
  let common=Object.getPrototypeOf(doc);
  while(common&&!common.isPrototypeOf(doc.body))common=Object.getPrototypeOf(common);
  const both=common??nodeProto;
  let win:EventTarget|undefined;
  addEventListener('threert:window',e=>{win=e.currentTarget!;},{once:true});
  dispatchEvent(new Event('threert:window'));
  Object.assign(both,{addEventListener:EventTarget.prototype.addEventListener,
    removeEventListener:EventTarget.prototype.removeEventListener,
    dispatchEvent:EventTarget.prototype.dispatchEvent,
    _eventParent(this:any){return this===doc?win:this.parentNode;}});
  const element=g.Element.prototype;
  if(optimize)cacheLabels(doc,element);
  const he=g.HTMLElement.prototype;
  const lp=Object.getPrototypeOf(doc.createElement('link'));
  const notifyLink=(el:any)=>{
    if(el?.localName==='link'&&!el.__trtLoaded&&el.isConnected&&el.getAttribute('href')){
      el.__trtLoaded=true;
      queueMicrotask(()=>el.dispatchEvent(new Event('load')));
    }
  };
  const linkHref=lp&&Object.getOwnPropertyDescriptor(lp,'href');
  if(linkHref?.set)set(lp,'href',{get:linkHref.get,set(v:string){this.__trtLoaded=false;linkHref.set!.call(this,v);notifyLink(this);}});
  for(const fn of ['appendChild','insertBefore'] as const){
    const orig=both[fn];
    if(typeof orig==='function')both[fn]=function(this:any,...args:any[]){
      const res=orig.apply(this,args);
      const child=args[0];
      if(child?.localName==='link')notifyLink(child);
      else if((this===doc.head||child?.nodeType===11)&&child?.querySelectorAll)
        for(const l of child.querySelectorAll('link[href]'))notifyLink(l);
      return res;
    };
  }
  const range=Object.getPrototypeOf(doc.createRange());
  range.getBoundingClientRect=function(){
    const p=this.commonAncestorContainer;
    const el=p?.nodeType===1?p:p?.parentElement;
    if(!el)return rect(0,0,0,0);
    if(!el.hasAttribute('data-trt-range'))el.setAttribute('data-trt-range','');
    return textBoxes.get(el)??box(el);
  };
  range.getClientRects=function(){return [this.getBoundingClientRect()];};
  // Libraries such as lil-gui create options with only a text label.
  // A missing value inherits that label, while value="" stays empty.
  const option=Object.getPrototypeOf(doc.createElement('option'));
  set(option,'value',{get(){
    return this.getAttribute('value')??this.textContent.replace(/[\t\n\f\r ]+/g,' ').replace(/^ | $/g,'');
  },set(value:string){this.setAttribute('value',String(value));}});
  const select=Object.getPrototypeOf(doc.createElement('select'));
  set(select,'value',{get(){
    return this.options[this.selectedIndex]?.value??'';
  },set(value:string){
    const s=String(value);
    this.selectedIndex=this.options.findIndex((o:any)=>o.value===s);
  }});
  set(select,'selectedIndex',{get(){
    const options=this.options;
    const i=options.findIndex((o:any)=>o.hasAttribute('selected'));
    return i<0&&options.length&&!this.hasAttribute('data-trt-unselected')?0:i;
  },set(i:number){
    const options=this.options,selected=options[i];
    this.toggleAttribute('data-trt-unselected',!selected);
    for(const o of options)if(o.hasAttribute('selected')!==(o===selected))o.toggleAttribute('selected',o===selected);
  }});
  const input=Object.getPrototypeOf(doc.createElement('input'));
  const inputVal=Object.getOwnPropertyDescriptor(input,'value');
  if(inputVal?.configurable&&inputVal.set&&inputVal.get){
    set(input,'value',{get:inputVal.get,set(value:string){
      const s=String(value??'');
      if(inputVal.get!.call(this)===s)return;
      inputVal.set!.call(this,s);
    }});
  }
  set(input,'checked',{get(){return this.hasAttribute('checked');},set(value:boolean){
    const b=!!value;
    if(this.hasAttribute('checked')===b)return;
    this.toggleAttribute('checked',b);
  }});
  set(input,'valueAsNumber',{get(){return Number(this.value);},set(value:number){this.value=String(value);}});
  if(optimize){
    let nodeCur=element;
    while(nodeCur&&!Object.hasOwn(nodeCur,'textContent'))nodeCur=Object.getPrototypeOf(nodeCur);
    const tc=nodeCur&&Object.getOwnPropertyDescriptor(nodeCur,'textContent');
    if(tc?.configurable&&tc.set&&tc.get){
      set(nodeCur,'textContent',{get:tc.get,set(this:any,value:any){
        const s=value==null?'':String(value);
        const first=this.firstChild;
        if(first&&first===this.lastChild&&first.nodeType===3){
          if(first.nodeValue===s)return;
          first.nodeValue=s;
          return;
        }
        if(!first&&s==='')return;
        tc.set!.call(this,s);
      }});
    }
    const tokenProto=doc.body?.classList&&Object.getPrototypeOf(doc.body.classList);
    if(tokenProto&&typeof tokenProto.toggle==='function'&&typeof tokenProto.contains==='function'){
      const origToggle=tokenProto.toggle,origAdd=tokenProto.add,origRemove=tokenProto.remove;
      tokenProto.toggle=function(token:string,force?:boolean){
        if(force!==undefined){
          const want=!!force;
          if(this.contains(token)===want)return want;
        }
        return origToggle.call(this,token,force);
      };
      if(typeof origAdd==='function')tokenProto.add=function(...tokens:string[]){
        if(tokens.length===1&&this.contains(tokens[0]))return;
        return origAdd.apply(this,tokens);
      };
      if(typeof origRemove==='function')tokenProto.remove=function(...tokens:string[]){
        if(tokens.length===1&&!this.contains(tokens[0]))return;
        return origRemove.apply(this,tokens);
      };
    }
  }
  const innerText=Object.getOwnPropertyDescriptor(element,'innerText');
  if(innerText?.get&&!innerText.set)set(element,'innerText',{get:innerText.get,set(value:string){this.textContent=value;}});
  const textBoxes=new WeakMap<any,ReturnType<typeof rect>>();
  const boxes=new WeakMap<any,ReturnType<typeof rect>>();
  const active=new Map<number,any>();
  const captures=new Map<number,any>();
  // Tracked nodes the HUD found under something else, or with pointer events off.
  let covered=new Set<any>();
  const display=()=>rect(0,0,innerWidth,innerHeight);
  if(desktop)addEventListener('resize',()=>{
    Object.assign(g.visualViewport,{width:innerWidth,height:innerHeight});
    g.visualViewport.dispatchEvent(new Event('resize'));
  });
  let tick=0;
  function track(el:any){
    if(!el.__trtKey){el.__trtKey=++tick;el.setAttribute('data-trt-id',String(tick));}
    if(!desktop||el.isConnected)active.set(el.__trtKey,el);
  }
  // Any element that listens for presses is a press target: the HUD measures it,
  // and touch and the menu's touchpad can land on it (hit.ts). onclick goes
  // through addEventListener in linkedom too.
  const listen=both.addEventListener;
  both.addEventListener=function(this:any,type:string,listener:any,options:any){
    if(this.nodeType===1&&!this.__trtPress&&PRESS_EVENTS.has(type)&&this!==doc.body&&this!==doc.documentElement){
      this.__trtPress=true;
      track(this);
    }
    return listen.call(this,type,listener,options);
  };
  const initialMounts=new WeakSet<any>();
  for(const el of doc.body?.querySelectorAll?.('div,main,section')??[]){
    if(!(el.textContent??'').trim())initialMounts.add(el);
  }
  const nativeText=canvasMeasure(()=>typeof g.OffscreenCanvas==='function'?
    new g.OffscreenCanvas(1,1).getContext('2d'):doc.createElement('canvas').getContext('2d'));
  const calibration=new FontCalibration((font,text)=>nativeText(font,text)??approximate(font,text));
  const measureText=calibration.measure;
  const box=(el:any)=>{
    if(el===doc.body||el===doc.documentElement)return display();
    if(!el.__trtKey&&el.isConnected)track(el);
    if(desktop&&el===primary)return display();
    const measured=boxes.get(el);
    if(measured)return measured;
    // The app's first tick precedes CSS layout. Empty mount containers in static HTML and canvases span the stage.
    if(el.localName==='canvas'||el.parentElement===doc.body||initialMounts.has(el))return display();
    // A node the WebView has not drawn yet, such as an off-screen clone a layout
    // group measures and removes at once: size its text from its styles.
    const px=(v:string,f:number)=>v?.endsWith('px')?parseFloat(v):f;
    const text=textBox(el,measureText);
    return rect(0,0,px(el.style?.width,text?text.width:16),px(el.style?.height,text?text.height:24));
  };
  const chosen=(x:number,y:number)=>pick(active.values(),el=>boxes.get(el),x,y,covered)||doc.querySelector('canvas')||doc.body;
  doc.elementFromPoint=chosen;
  element.getBoundingClientRect=function(){return box(this);};
  element.getClientRects=function(){
    if(!this.isConnected||this.hidden||this.style?.display==='none')return [];
    const b=box(this);return b.width||b.height?[b]:[];
  };
  for(const k of ['clientWidth','offsetWidth','clientHeight','offsetHeight']){
    set(element,k,{get(){return k.endsWith('Width')?box(this).width:box(this).height;}});
  }
  element.setPointerCapture=function(id:number){captures.set(id,this);};
  element.hasPointerCapture=function(id:number){return captures.get(id)===this;};
  element.releasePointerCapture=function(id:number){captures.delete(id);};
  // The Android companion turns its touchpad into a relative input device.
  // Desktop entries wait for the window system to grant the lock.
  if(!desktop){
    doc.exitPointerLock=()=>{doc.pointerLockElement=null;doc.dispatchEvent(new Event('pointerlockchange'));};
    element.requestPointerLock=async function(){doc.pointerLockElement=this;doc.dispatchEvent(new Event('pointerlockchange'));};
  }
  element.requestFullscreen=async function(){doc.fullscreenElement=this;};
  element.scrollIntoView=()=>{};
  if(!element.animate)element.animate=function(){
    let onfinish:((e:any)=>void)|null=null,oncancel:((e:any)=>void)|null=null;
    const finished=Promise.resolve(null as any);
    const anim:any={playState:'finished',currentTime:0,playbackRate:1,effect:null,timeline:null,finished,
      play(){},pause(){},reverse(){},commitStyles(){},persist(){},
      finish(){anim.playState='finished';onfinish?.({target:anim});},
      cancel(){anim.playState='idle';oncancel?.({target:anim});},
      addEventListener(t:string,cb:any){if(t==='finish')queueMicrotask(()=>cb?.({target:anim}));},
      removeEventListener(){},
      get onfinish(){return onfinish;},set onfinish(fn){onfinish=fn;if(fn)queueMicrotask(()=>fn({target:anim}));},
      get oncancel(){return oncancel;},set oncancel(fn){oncancel=fn;}};
    return anim;
  };
  if(!element.getAnimations)element.getAnimations=()=>[];
  he.click=function(){if(!this.disabled)this.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));};
  he.focus=function(){doc.activeElement=this;this.dispatchEvent(new Event('focus'));};
  he.blur=function(){doc.activeElement=doc.body;this.dispatchEvent(new Event('blur'));};
  // Route every ordinary 2D canvas to the same ThreeRT canvas implementation used on desktop.
  const cp=Object.getPrototypeOf(doc.createElement('canvas'));
  const previews=new CanvasPreviews();
  const windowCanvas=g.__threertGpuCanvas;
  let primary:any;
  if(desktop)cp._eventParent=function(){return this.parentNode??(this===primary?doc:null);};
  function bindWindow(canvas:any){
    if(!(canvas instanceof cp.constructor)||canvas.ownerDocument!==doc)
      throw new Error("Provide a document canvas or omit canvas");
    if(primary===canvas)return canvas;
    if(primary)throw new Error("The native window supports one active presentation canvas");
    if(canvas._context)throw new Error("Cannot present a canvas that already has an offscreen context");
    primary=canvas;
    canvas.setAttribute('data-trt-surface','');
    windowCanvas.width=canvas.width;
    windowCanvas.height=canvas.height;
    return canvas;
  }
  function unbindWindow(canvas:any){
    if(!primary||primary!==canvas)return;
    primary.removeAttribute('data-trt-surface');
    primary._context=primary._kind=undefined;
    primary=undefined;
  }
  for(const k of ['width','height']){
    const d=Object.getOwnPropertyDescriptor(cp,k)!;
    set(cp,k,{get:d.get,set(this:any,n:number){
      n=Math.max(1,Math.min(8192,Math.floor(+n||0)));
      d.set!.call(this,n);
      if(primary===this)windowCanvas[k]=n;
      else this._onResize?.(this.width,this.height);
    }});
  }
  cp._setSurface=function(_:string,id:number){this._surface=id;};
  cp.toBlob=function(callback:(blob:Blob|null)=>void,type:string,q:number){
    const data=this.toDataURL(type,q);
    previews.mark(this);
    fetch(data).then(r=>r.blob()).then(callback,()=>callback(null));
  };
  cp.toDataURL=function(type:string,q:number){return surfaces.toDataURL!(this,type,q);};
  cp.getContext=function(kind:string,opts:any){
    if(this._context)return this._kind===kind?this._context:null;
    if(!desktop&&kind==='webgpu'&&!primary&&this.__trtStage!==false)bindWindow(this);
    if(primary===this){
      if(kind!=='webgpu')return null;
      this._kind=kind;
      this._context=windowCanvas.getContext(kind);
      this._context.canvas=this;
      return this._context;
    }
    const make=surfaces.contextFactories.get(kind);
    if(!make)return null;
    this._kind=kind;
    const ctx=this._context=make(this,opts);
    if(kind==='webgpu'&&ctx&&typeof ctx.getCurrentTexture==='function'){
      const canvas=this;
      const origGet=ctx.getCurrentTexture.bind(ctx);
      ctx.getCurrentTexture=function(){
        canvas.__trtGpuDirty=true;
        previews.watchGpu(canvas);
        return origGet();
      };
      previews.watchGpu(canvas);
    }
    return ctx;
  };
  const ip=Object.getPrototypeOf(doc.createElement('img'));
  ip._imageId=0;
  ip._loaded=function(id:number,w:number,h:number){
    this._imageId=id; this.naturalWidth=w;this.naturalHeight=h;this.complete=true;
    if(!this.width)this.width=w;if(!this.height)this.height=h;
    this.dispatchEvent(new Event('load'));
  };
  ip._failed=function(){this.complete=true;this.dispatchEvent(new Event('error'));};
  ip.decode=function(){return this.complete?Promise.resolve():new Promise((res,rej)=>{
    this.addEventListener('load',res,{once:true});this.addEventListener('error',rej,{once:true});
  });};
  set(ip,'src',{get(){return this.getAttribute('src')||'';},set(url:string){
    this.setAttribute('src',url);this.complete=false;surfaces.loadImage!(this,url);
  }});
  g.Image=function(w?:number,h?:number){const im=doc.createElement('img');if(w)im.width=w;if(h)im.height=h;return im;};
  g.Image.prototype=ip;

  const tracked='button,a,input,select,textarea,label,canvas,[role=button],[data-action],[tabindex],[data-trt-id]';
  const mutations=new OverlayChanges(doc,g.MutationObserver,desktop);
  onBlobDataReady=()=>{mutations.invalidate();};
  if(optimize){
    for(const target of [Object.getPrototypeOf(doc),element]){
      if(!target)continue;
      const qs=target.querySelector,qsa=target.querySelectorAll;
      if(typeof qs==='function'&&Object.hasOwn(target,'querySelector')){
        let gen=-1;
        let map=new WeakMap<object,Map<string,any>>();
        target.querySelector=function(sel:string){
          if(typeof sel!=='string'||sel.length>96)return qs.call(this,sel);
          if(gen!==mutations.generation){gen=mutations.generation;map=new WeakMap();}
          let m=map.get(this);
          if(!m)map.set(this,m=new Map());
          else if(m.has(sel))return m.get(sel);
          const res=qs.call(this,sel);
          if(m.size<64)m.set(sel,res);
          return res;
        };
      }
      if(typeof qsa==='function'&&Object.hasOwn(target,'querySelectorAll')){
        let gen=-1;
        let map=new WeakMap<object,Map<string,any[]>>();
        target.querySelectorAll=function(sel:string){
          if(typeof sel!=='string'||sel.length>96||sel===tracked||sel==='style,link[rel=stylesheet]')return qsa.call(this,sel);
          if(gen!==mutations.generation){gen=mutations.generation;map=new WeakMap();}
          let m=map.get(this);
          if(!m)map.set(this,m=new Map());
          else if(m.has(sel))return m.get(sel)!;
          const res=Array.from(qsa.call(this,sel));
          if(m.size<32)m.set(sel,res);
          return res;
        };
      }
    }
  }
  const smallCanvases=new Set<any>();
  const bitmaps=new WeakMap<any,string>();
  let sentHead:string|undefined,sentBody='';
  let started=false;
  let lastTime=-1e3,lastCanvasTime=-1e3,lastGpuTime=-1e3;
  function flush(time:number) {
    // Reduce bridge work on unchanged HUDs. Only the DOM, never a captured 3D frame, is sent.
    if(time-lastTime<(desktop?15:80))return;
    const dueCanvases=smallCanvases.size>0&&time-lastCanvasTime>=160;
    const dueGpu=previews.hasDirtyGpu()&&time-lastGpuTime>=110;
    if(!mutations.dirty&&!dueCanvases&&!dueGpu&&!previews.pending&&(!calibration.pending||(desktop&&!started)))return;
    lastTime=time;
    const patches=mutations.take();
    if(!patches&&desktop&&!started){
      // Leave a canvas-only application on the original direct window path.
      // No WebView, no serialization and no readback of the stage.
      const content=Array.from(doc.body.childNodes).some((node:any)=>
        node!==primary&&(node.nodeType===3?node.nodeValue.trim():node.nodeType===1&&node.localName!=='script'));
      if(!content){
        mutations.snapshot(()=>{});
        return;
      }
      started=true;
    }
    if(desktop&&!started)return;
    if(!patches)mutations.snapshot(()=>{
      active.clear();
      smallCanvases.clear();
      for (const e of doc.querySelectorAll(tracked)) {
        track(e);
        if(e.localName==='canvas'&&e._kind==='2d'){
          if(e.width*e.height<=widgetPixels)smallCanvases.add(e);
          else previews.attach(e);
        }else if(e.localName==='canvas'&&e._kind==='webgpu'&&e!==primary){
          previews.attach(e);
        }
      }
    });
    const images:Array<[number,string]>=[];
    if(previews.pending)previews.take(images);
    if(dueGpu||!patches){
      lastGpuTime=time;
      previews.takeGpu(images);
    }
    // A game's tiny 2D widgets (such as a radar) are independent of its GPU surface.
    if(!patches||dueCanvases){
      if(smallCanvases.size)lastCanvasTime=time;
      for(const c of smallCanvases){
        if(!c.isConnected||c.width*c.height>widgetPixels){smallCanvases.delete(c);continue;}
        const data=c.toDataURL();
        if(data!==bitmaps.get(c)){bitmaps.set(c,data);images.push([c.__trtKey,data]);}
      }
    }
    const probes=calibration.pending?calibration.take():undefined;
    if(patches){
      if(patches.length){
        sentBody='';
        for(const p of patches)if(p.attrs?.style)p.attrs.style=rewriteHudBlobs(p.attrs.style);
      }
      if(images.length||patches.length||probes)post({type:'overlay',patches,images,probes});
      return;
    }
    const head=Array.from(doc.head.querySelectorAll('style,link[rel=stylesheet]'),(e:any)=>e.outerHTML).join('');
    const rawBody=Array.from(doc.body.childNodes,(e:any)=>e.localName==='script'?'':e.outerHTML??(e.nodeType===3?e.toString():'')).join('');
    const body=rewriteHudBlobs(rawBody);
    const cls=doc.body.className,style=doc.body.getAttribute('style')||'';
    const htmlClass=doc.documentElement.className,htmlStyle=doc.documentElement.getAttribute('style')||'';
    const combined=cls+'|'+style+'|'+htmlClass+'|'+htmlStyle+'|'+body;
    if(head!==sentHead||combined!==sentBody){
      // A structural HUD change does not invalidate a previously sent
      // stylesheet. Keep an empty string significant when styles are removed.
      post({type:'overlay',head:head===sentHead?undefined:head,body,cls,style,htmlClass,htmlStyle,images,probes});
      sentHead=head;sentBody=combined;
    }else if(images.length||probes)post({type:'overlay',images,probes});
  }
  const touch=installTouch(g,e=>active.get(e.target??0)??chosen(e.x,e.y),captures);
  function inputEvent(e:any){
    if(e.type==='hud-ready'){
      mutations.invalidate();sentHead=undefined;sentBody='';lastTime=-1e3;lastCanvasTime=-1e3;lastGpuTime=-1e3;
      previews.reset();
      calibration.retry();
      for(const canvas of smallCanvases)bitmaps.delete(canvas);
      flush(performance.now());
    }else if(e.type==='fonts'){
      if(Array.isArray(e.widths)&&calibration.apply(e.widths)){
        let done:any;
        try{done=new Event('loadingdone');Object.defineProperty(done,'fontfaces',{value:[]});}catch{done??={type:'loadingdone',fontfaces:[]};}
        fonts.dispatchEvent(done);
      }
    }else if(e.type==='layout'){
      covered=new Set((e.covered??[]).map((id:number)=>active.get(id)).filter(Boolean));
      for(const [id,x,y,w,h,tx,ty,tw,th] of e.boxes){
        const el=active.get(id);
        if(el){
          boxes.set(el,rect(x,y,w,h));
          if(tw!==undefined)textBoxes.set(el,rect(tx,ty,tw,th));
        }
      }
      for(const obs of resizeObservers){
        const changed:any[]=[];
        for(const [target,prev] of obs.targets){
          if(!target.isConnected)continue;
          const r=target.getBoundingClientRect();
          if(r.width!==prev.w||r.height!==prev.h){
            prev.w=r.width;prev.h=r.height;
            changed.push({target,contentRect:r});
          }
        }
        if(changed.length)obs.cb(changed,obs.ro);
      }
    }else if(e.type==='touch'){
      touch.send(e);
    }else if(e.type==='suspend')touch.cancel();
    else if(e.type==='form'){
      const el=active.get(e.target);
      if(!el?.isConnected||!el.matches('input,select,textarea')||el.disabled)return true;
      if(el.localName==='select'&&Number.isInteger(e.selectedIndex))el.selectedIndex=e.selectedIndex;
      else if(typeof e.value==='string')el.value=e.value;
      if(typeof e.checked==='boolean'&&el.checked!==e.checked){
        if(el.type==='radio'&&e.checked)
          for(const other of doc.querySelectorAll('input[type=radio]'))if(other.name===el.name)other.checked=false;
        el.checked=e.checked;
      }
      if(e.event==='input'&&desktop&&e.edit)el.dispatchEvent(new InputEvent('input',{...e.edit,bubbles:true}));
      else if(e.event==='input'||e.event==='change')el.dispatchEvent(new Event(e.event,{bubbles:true}));
    }else return false;
    return true;
  }
  // The game menu's touchpad uses the same hit testing and pointer capture as touch.
  function pickAt(x:number,y:number){
    const hit=chosen(x,y);
    return hit===doc.body||hit?.localName==='canvas'?primary??hit:hit;
  }
  return {doc,flush,primary:()=>primary,input:inputEvent,pick:pickAt,captures,
    target:(id:number,key:number)=>id?active.get(id):mutations.node(key),
    track,bindWindow,unbindWindow};
}
