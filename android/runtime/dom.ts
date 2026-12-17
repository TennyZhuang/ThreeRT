// Mobile player policy. The desktop adapter installs the same document with
// its own platform identity, canvas binding, viewport and input transport.
import { installDocument as install } from '../../runtime/dom/document.ts';

export function installDocument(html:string,coarse=true){
  const g=globalThis as any;
  g.navigator.platform='Linux aarch64';
  g.navigator.userAgent='Mozilla/5.0 (Linux; Android 15; ThreeRT) AppleWebKit/605.1.15 ThreeRT/0.1';
  // What the page is told about its pointer follows the scheme it is played with
  // (android/INPUT.md). Pages show their own touch controls for a coarse pointer
  // and keyboard or controller hints for a fine one. Touches reach the page either way.
  g.navigator.maxTouchPoints=coarse?5:0;
  if(coarse)g.ontouchstart=null;else delete g.ontouchstart;
  g.navigator.getGamepads=()=>[];
  if(g.__boot&&(g.__boot.adaptive||g.__boot.fixed)&&g.__boot.tune!=='stock'){
    const lowTier=g.__boot.adaptive&&(g.__boot.preset==='mobile'||g.__boot.preset==='rapid');
    const initH=g.__boot.adaptive?(lowTier?Math.min(g.__boot.initialHeight,g.__boot.minNormalHeight||360):g.__boot.initialHeight):g.__boot.resolution;
    if(initH>0)Object.defineProperty(g,'devicePixelRatio',{value:initH/540,configurable:true,writable:true});
  }
  const dom=install(html,{
    surfaces:g.__androidSurfaces,
    post:message=>g.__androidPost(JSON.stringify(message)),
    optimize:g.__boot?.tune!=='stock',
  });
  g.__inputEvent=(event:any)=>{
    if(event.type==='touch'&&event.phase==='down'&&g.__boot?.benchmark&&!g.__measurementEnded)g.__stopTrial?.();
    if(!dom.input(event))g.__pad?.(event);
  };
  g.__domBridge={pick:dom.pick,captures:dom.captures};
  return dom;
}
