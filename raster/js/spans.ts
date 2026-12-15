import {instanceRanges} from './programs.ts';

// Keep the original instance_index, including for node materials reading
// instance attributes. Only record slices for this exact list and camera.
export function instanceSpans(renderer:any) {
  const backend=renderer.backend;
  if(!backend||backend[instanceRanges])return;
  const spans=new Map<object,{ranges:Uint32Array,camera:any,material:any,count:number}>();
  backend[instanceRanges]=(ro:any,draw:any)=>{
    const v=spans.get(ro.object);
    if(v&&ro.camera===v.camera&&ro.material===v.material&&draw.instanceCount===v.count)return v.ranges;
  };
  return {
    set(o:any,m:any,camera:any,ranges:Uint32Array){
      spans.set(o,{ranges,camera,material:m,count:o.count});
    },
    clear(){spans.clear();}
  };
}

export type InstanceSpans=NonNullable<ReturnType<typeof instanceSpans>>;

// Join short gaps instead of multiplying draw calls on densely decorated
// views. A conservative span may include extra instances, never omit a live one.
export function selectedSpans(selected:Int32Array,count:number,storage:Uint32Array) {
  let first=selected[0],last=first,used=0;
  for(let i=1;i<count;i++){
    const id=selected[i];
    if(id-last>3&&used+2<storage.length){
      storage[used++]=first;
      storage[used++]=last-first+1;
      first=id;
    }
    last=id;
  }
  storage[used++]=first;
  storage[used++]=last-first+1;
  return storage.subarray(0,used);
}

// A zero width or height collapses the sprite quad. Accept only a direct,
// CPU-backed scalar instance attribute, never infer visibility from color.
function scaleAxis(node:any,n:number) {
  if(node?.type!=='BufferAttributeNode'||!node.instanced||node.bufferOffset||
     node.bufferStride||node.updateType&&node.updateType!=='none')return;
  const a=node.value;
  if(a?.isInstancedBufferAttribute&&a.itemSize===1&&a.count>=n&&a.meshPerAttribute===1&&
      !a.isStorageBufferAttribute&&!a.normalized&&a.array instanceof Float32Array)return a;
}

// Alpha particles can cover the display dozens of times even at 324p.
// Estimate the area of camera-facing quads in screens from r187's direct
// position + scalar size attributes. Keep the same IDs across frames as
// density changes. No writes to the simulation, nor to its upload buffers.
export function coverageSpans(o:any,m:any,camera:any,scale:any,v:any,limit:number) {
  const n=o.count,node=m.positionNode,p=node?.value;
  if(!(limit>0)||m.scaleNode?.value!==scale||!m.transparent||m.depthWrite||!m.sizeAttenuation||
     m.alphaTest||m.alphaHash||m.fragmentNode||m.depthNode||!camera.isPerspectiveCamera||
     o.center?.x!==.5||o.center.y!==.5||node?.type!=='BufferAttributeNode'||
     !node.instanced||node.bufferOffset||node.bufferStride||node.updateType!=='none'||
     !p?.isInstancedBufferAttribute||p.itemSize!==3||p.count<n||p.meshPerAttribute!==1||
     p.isStorageBufferAttribute||p.normalized||!(p.array instanceof Float32Array))return;
  v.modelView??=camera.matrixWorldInverse.clone();
  const a=v.modelView.multiplyMatrices(camera.matrixWorldInverse,o.matrixWorld).elements;
  const f=camera.projectionMatrix.elements;
  if(f[8]||f[9]||f[11]!==-1)return;
  const sx=Math.hypot(a[0],a[1],a[2])*f[0]*.5;
  const sy=Math.hypot(a[4],a[5],a[6])*f[5]*.5;
  const start=v.range[0],end=start+v.range[1];
  const xyz=p.array,size=scale.array;
  if(!v.area||v.area.length<n)v.area=new Float32Array(n);
  const area=v.area;
  let total=0;
  for(let i=start;i<end;i++){
    area[i]=0;
    if(!size[i])continue;
    const k=i*3,x=xyz[k],y=xyz[k+1],z=xyz[k+2];
    const depth=-(a[2]*x+a[6]*y+a[10]*z+a[14]);
    if(depth<camera.near||depth>camera.far)continue;
    const side=Math.abs(size[i])/depth;
    const u=f[0]*(a[0]*x+a[4]*y+a[8]*z+a[12])/depth;
    const w=f[5]*(a[1]*x+a[5]*y+a[9]*z+a[13])/depth;
    if(Math.abs(u)>1+sx*side*1.415||Math.abs(w)>1+sy*side*1.415)continue;
    total+=area[i]=Math.min(1,sx*side)*Math.min(1,sy*side);
  }
  if(!(total>limit)||!Number.isFinite(total))return;
  const ranges=v.ranges??=new Uint32Array(64);
  const density=limit/total;
  let used=0,last=-2,spent=0,first=-1;
  for(let i=start;i<end;i++){
    const cost=area[i];
    if(!cost)continue;
    if(first===-1)first=i;
    // A fixed low-discrepancy order avoids flicker from random thinning.
    if((Math.imul(i+1,0x9e3779b1)>>>0)>density*4294967296||spent+cost>limit)continue;
    if(i===last+1)ranges[used-1]++;
    else{
      if(used===ranges.length)break;
      ranges[used++]=i;ranges[used++]=1;
    }
    spent+=cost;
    last=i;
  }
  if(!used){ranges[0]=first;ranges[1]=1;used=2;}
  return ranges.subarray(0,used);
}

export function spriteSpans(spans:InstanceSpans|undefined){
  const cache=new WeakMap<any,any>();
  return function visible(o:any,m:any,camera:any,limit=0){
    const n=o.count;
    if(!o.isSprite||!m.isSpriteNodeMaterial||n<64||n>65536||m.vertexNode||m.stencilWrite||
       Object.hasOwn(o,'onBeforeRender')||Object.hasOwn(o,'onAfterRender')||
       Object.hasOwn(m,'onBeforeRender'))return true;
    const scale=m.scaleNode;
    const a=scale?.type==='JoinNode'&&scale.nodes?.length===2&&scale.nodeType==='vec2'?
      scaleAxis(scale.nodes[0],n)??scaleAxis(scale.nodes[1],n):scaleAxis(scale,n);
    if(!a)return true;
    let v=cache.get(o);
    if(!v){v={range:new Uint32Array(2)};cache.set(o,v);}
    if(v.version!==a.version||v.count!==n||v.array!==a.array){
      const data=a.array;
      let start=0,end=n;
      while(start<end&&data[start]===0)start++;
      while(end>start&&data[end-1]===0)end--;
      v.range[0]=start;
      v.range[1]=end-start;
      v.version=a.version;
      v.array=a.array;
      v.count=n;
    }
    if(!v.range[1])return false;
    const ranges=spans&&coverageSpans(o,m,camera,a,v,limit);
    if(ranges)spans!.set(o,m,camera,ranges);
    else if(v.range[1]<n)spans?.set(o,m,camera,v.range);
    return true;
  };
}
