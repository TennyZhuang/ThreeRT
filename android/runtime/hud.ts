import {installHUD} from '../../runtime/dom/hud.ts';

const send=(msg:object)=>console.log('TRT:'+JSON.stringify(msg));
installHUD(send,{width:960,height:540});
for(const phase of ['down','move','up','cancel']) {
  document.addEventListener('pointer'+phase,(event)=>{
    const e=event as PointerEvent;
    const node=(e.target as Element)?.closest?.('[data-trt-id]');
    if(!node?.matches('input,select,textarea,label,option'))e.preventDefault();
    send({type:'touch',phase,pointerType:e.pointerType,pressure:e.pressure,target:Number(node?.getAttribute('data-trt-id')??0),
      id:e.pointerId,x:e.clientX*960/innerWidth,y:e.clientY*540/innerHeight,
      mx:e.movementX*960/innerWidth,my:e.movementY*540/innerHeight});
  },{passive:false,capture:true});
}
document.addEventListener('click',e=>{
  if(!(e.target as Element)?.closest?.('input,select,textarea,label,option'))e.preventDefault();
},true);
