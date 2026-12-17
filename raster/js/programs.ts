// The material compiler hands native resources to a single Rust render pass.
// The order of TSL programs, builtins, occlusion queries and copies is kept.
// No replay past frame boundaries. The receiver fuses adjacent lists and
// resolves generational slab IDs at encoding time.
const installed = new WeakSet<object>();

// Optional renderer-side culling. The runtime and project can be separate
// bundles in the same realm. A hook returns sorted [first, count] pairs,
// an empty view for a fully culled draw or undefined for the original draw.
export const instanceRanges=Symbol.for('threert.raster.instanceRanges');
// An immutable geometry can have holes after culling. Resolve its TSL nodes,
// uniforms, bindings and buffers once, then encode the surviving subranges.
// The active span belongs to the explicitly marked mesh for this call only.
export const vertexRanges=Symbol.for('threert.raster.vertexRanges');
export type VertexRanges={data:Uint32Array,used:number};

function validateVertices(split:VertexRanges,draw:any) {
  const {data,used}=split;
  if(!(data instanceof Uint32Array)||!Number.isInteger(used)||used<2||used%2||used>data.length||
      draw.instanceCount!==1)throw TypeError('Invalid ThreeRT vertex ranges');
  for(let i=0,end=0;i<used;i+=2) {
    if(data[i]<end||!data[i+1]||(end=data[i]+data[i+1])>draw.vertexCount)
      throw RangeError('ThreeRT vertex ranges must be disjoint and within the draw');
  }
}

export function installPrograms(renderer:any) {
  const backend=renderer.backend;
  if(!backend?.isWebGPUBackend||installed.has(backend))return;
  const standard=backend._draw;
  if(!standard)throw Error('ThreeRT requires the r187 material frontend');
  const words=new Uint32Array(9+8+16);
  // Reuse exact-length views. This lets JSC copy each whole packet into
  // the command stream in bulk, including when the layout changes.
  const packets=Array.from({length:words.length+1},(_,n)=>words.subarray(0,n));
  installed.add(backend);
  backend[vertexRanges]=true;
  backend._draw=function(ro:any,info:any,data:any,program:any,groups:any[],attributes:any[],
      draw:any,pass:any,sets:any,cameraSlot=-1) {
    const {object,context,material}=ro;
    const split:VertexRanges|undefined=object[vertexRanges];
    if(split)validateVertices(split,draw);
    // Bundles, multiview and dynamic pipeline state use the same GPU pass,
    // preserving all explicit WebGPU commands around native draw lists.
    if(!pass._raster||cameraSlot!==-1||object.isBatchedMesh||context.stencil&&material.stencilWrite||
       material.blending===5||groups.length>8||attributes.length>16||ro.getIndirect()!=null) {
      if(!split)return standard.call(this,ro,info,data,program,groups,attributes,draw,pass,sets,cameraSlot);
      if(ro.getIndirect()!=null||object.isBatchedMesh)throw Error('Cannot split indirect or batched draws');
      for(let j=0;j<split.used;j+=2) {
        const range={...draw,firstVertex:draw.firstVertex+split.data[j],vertexCount:split.data[j+1]};
        standard.call(this,ro,info,data,program,groups,attributes,range,pass,sets,cameraSlot);
      }
      return;
    }
    const ranges=draw.instanceCount>1?this[instanceRanges]?.(ro,draw):undefined;
    if(ranges!==undefined) {
      if(!(ranges instanceof Uint32Array)||ranges.length%2)throw TypeError('Invalid ThreeRT instance ranges');
      if(!ranges.length)return;
      for(let i=0,end=0;i<ranges.length;i+=2) {
        if(ranges[i]<end||!ranges[i+1]||(end=ranges[i]+ranges[i+1])>draw.instanceCount)
          throw RangeError('ThreeRT instance ranges must be disjoint and within the draw');
      }
    }
    const index=ro.getIndex();
    let n=9;
    words[0]=program._id;
    words[1]=draw.vertexCount;
    words[2]=draw.instanceCount;
    words[3]=draw.firstVertex;
    words[4]=0;
    // A changed LOD can select an index stream that was never bound to
    // this otherwise cached render object. Use Three's normal upload and
    // disposal tracking before the first draw with the new stream.
    let buffer=index&&this.get(index).buffer;
    if(index&&!buffer&&index.isBufferAttribute){
      renderer._geometries?.attributes?.update(index,2); // r187 AttributeType.INDEX
      buffer=this.get(index).buffer;
    }
    words[5]=buffer?buffer._id:0;
    if(index&&words[5]===0)throw Error('ThreeRT lost an index buffer before submission');
    words[6]=index&&!(index.array instanceof Uint16Array)?1:0;
    words[7]=groups.length;
    words[8]=attributes.length;
    for(let i=0;i<groups.length;i++)words[n++]=this.get(groups[i]).group._id;
    for(let i=0;i<attributes.length;i++)words[n++]=this.get(attributes[i]).buffer._id;
    if(split)for(let j=0;j<split.used;j+=2) {
      words[3]=draw.firstVertex+split.data[j];
      words[1]=split.data[j+1];
      pass._raster(packets[n],n);
    }
    else if(ranges===undefined)pass._raster(packets[n],n);
    else for(let i=0;i<ranges.length;i+=2) {
      // Preserve the original per-instance vertex data and instance_index.
      words[4]=ranges[i];
      words[2]=ranges[i+1];
      pass._raster(packets[n],n);
    }
    // Avoid making a later explicit draw inherit a stale cache. There is no
    // per-draw allocation for a run of native programs.
    if(sets.pipeline!==null) {
      sets.pipeline=null;
      sets.attributes={};
      sets.bindingGroups=[];
      sets.index=null;
    }
    if(split)for(let j=1;j<split.used;j+=2)info.update(object,split.data[j],1);
    else if(ranges===undefined)info.update(object,draw.vertexCount,draw.instanceCount);
    else for(let i=1;i<ranges.length;i+=2)info.update(object,draw.vertexCount,ranges[i]);
  };
}
