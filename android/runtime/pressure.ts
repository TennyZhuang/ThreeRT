import type {DrawLimits} from './budget.ts';

// Resolution alone cannot fix a vertex or CPU bottleneck. Adjust the
// projected sizes of small details in discrete steps, without recompilation,
// clock scaling, skipping input or dropping simulation updates.
export function scenePressure(base:DrawLimits,target:number) {
  const limits={...base};
  let last=0,total=0,frames=0,slow=0,good=0,step=0;
  const period=1000/(target===60?60:30);
  function observe(now:number){
    const gap=now-last;
    last=now;
    if(gap<=0||gap>1000){
      total=frames=good=slow=0;
      return;
    }
    total+=gap;
    frames++;
    if(gap>period*1.3)slow++;
    if(total<650||frames<6&&total<1250)return;
    const strained=total>frames*period*1.18||slow*4>=frames;
    const easy=total<=frames*period*1.045&&slow<=1;
    good=easy?good+1:0;
    const next=strained?Math.min(3,step+(total>frames*50?2:1)):good>=5?Math.max(0,step-1):step;
    total=frames=slow=0;
    if(step===next)return;
    step=next;
    good=0;
    limits.detailPixels=Math.min(20,base.detailPixels+step*4);
    limits.instancePixels=Math.min(27,base.instancePixels+step*5);
    limits.reflectionHz=step>=2?0:base.reflectionHz/(step+1);
    limits.particleLayers=Math.max(.65,base.particleLayers/(1+.65*step));
    if(step>=2||base.skipDenseVolumes)limits.skipDenseVolumes=true;
    else delete limits.skipDenseVolumes;
    return step;
  }
  return {limits,observe};
}
