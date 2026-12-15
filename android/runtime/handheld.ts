// Public Android SDK extension. Call once during setup, then call the
// returned function from the game's existing frame. No extra rAF, timer,
// native surface or retained snapshot of a game's state.
export function hudUpdater<T extends unknown[]>(
  paint:(...args:T)=>void, hz=12, now=()=>performance.now()
){
  if(typeof paint!=='function')throw new TypeError('Expected a HUD draw function');
  if(!Number.isFinite(hz)||hz<=0||hz>240)throw new RangeError('Expected a HUD rate in (0, 240]');
  const period=1000/hz;
  let due=-Infinity,last=-Infinity;
  const update=function(this:unknown,...args:T){
    const t=now();
    const reset=t<last||t-due>=period;
    last=t;
    if(!reset&&t<due)return false;
    due=(reset?t:due)+period;
    paint.apply(this,args);
    return true;
  };
  update.invalidate=()=>{due=-Infinity;};
  return update;
}
