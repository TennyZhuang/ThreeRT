// Pinned BufferGeometry calls repeatedly recompute a sphere for the same
// interleaved model. Its morph *influences* are irrelevant: Three bounds all
// target positions together. Preserve Three's exact result on a hit and use
// its implementation on a miss, including normalization, stride and padding.
type Snapshot=(view:ArrayBufferView)=>((view:ArrayBufferView)=>boolean)|undefined;
type FastBounds=(geometry:any)=>boolean|null|undefined;
type Check=(attribute:any)=>boolean;

function standard(a:any,key:string) {
  if (!a || Object.hasOwn(a,key))return false;
  let proto=Object.getPrototypeOf(a);
  while (proto && !Object.hasOwn(proto,key))proto=Object.getPrototypeOf(proto);
  return !!proto && typeof proto[key]==='function' && !Object.getPrototypeOf(proto)?.[key];
}

function remember(a:any, snapshot:Snapshot):Check|undefined {
  if(!a || a.itemSize!==3 || !a.count || a.isGLBufferAttribute || a.isInstancedBufferAttribute ||
      (!a.isInterleavedBufferAttribute&&!a.isBufferAttribute) || !standard(a,'getX') ||
      !standard(a,'getY') || !standard(a,'getZ') || !ArrayBuffer.isView(a.array))return;
  const {data,offset,itemSize,count,normalized,getX,getY,getZ}=a;
  const stride=data?.stride;
  const check=snapshot(a.array);
  if(!check)return;
  return b=>a===b && data===b.data && stride===data?.stride && offset===b.offset &&
    itemSize===b.itemSize && count===b.count && normalized===b.normalized &&
    getX===b.getX && getY===b.getY && getZ===b.getZ && check(b.array);
}

function capture(g:any,snapshot:Snapshot) {
  const {boundingSphere:sphere,morphTargetsRelative:relative,computeBoundingSphere:method}=g;
  const {x,y,z}=sphere.center,r=sphere.radius;
  if(![x,y,z,r].every(Number.isFinite))return;
  const base=remember(g.attributes.position,snapshot);
  if(!base)return;
  const morph=g.morphAttributes.position;
  const checks:Check[]=[];
  if(morph){
    for(const attr of morph){
      const check=remember(attr,snapshot);
      if(!check)return;
      checks.push(check);
    }
  }
  return ()=>{
    if(g.boundingSphere!==sphere || g.morphTargetsRelative!==relative || g.computeBoundingSphere!==method ||
        x!==sphere.center.x || y!==sphere.center.y || z!==sphere.center.z || r!==sphere.radius ||
        !base(g.attributes.position) || checks.length!==(g.morphAttributes.position?.length??0))return false;
    for(let i=0;i<checks.length;i++)if(!checks[i](g.morphAttributes.position[i]))return false;
    return true;
  };
}

export function cachedBounds(previous:FastBounds,snapshot?:Snapshot):FastBounds {
  if(!snapshot)return previous;
  const entries=new WeakMap<object,(()=>boolean)|null>();
  return g=>{
    if (!g?.isBufferGeometry || !g.attributes?.position?.isInterleavedBufferAttribute ||
        !g.morphAttributes || (g.morphAttributes.position?.length??0)>4 ||
        !g.boundingSphere?.center?.isVector3 || !standard(g,'computeBoundingSphere'))return previous(g);
    const valid=entries.get(g);
    if(valid?.())return true;
    if(valid!==undefined){
      // Streaming geometry stays on its original path after the first edit.
      if(valid)entries.set(g,null);
      return previous(g);
    }
    // The installed BufferGeometry method may call back through this cache.
    // Mark the miss before invoking it, then remember only a complete result.
    entries.set(g,null);
    g.computeBoundingSphere();
    entries.set(g,capture(g,snapshot)??null);
    return true;
  };
}
