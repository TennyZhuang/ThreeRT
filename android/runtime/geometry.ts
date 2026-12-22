import {cachedBounds} from './bounds.ts';

type Stats={counted:number,trees:number,primitiveBounds:number,samples:number,kept:number,probes:number,batches:number,batchedRays:number,replays:number,oriented:number,rotations:number,bounds:number,edges:number,faces:number,retained:number,fallbacks:number};
const {sin,cos}=Math;
let stats:Stats|undefined;
export const geometryStats=()=>stats;

// Generic JSC/native geometry & BVH query bridge for Three.js Raycaster and bounds.
export function installQueries(native:any,original:Function,onHits:(n:number)=>void,versionedQueries=false) {
  const kernels=geometryKernels(native,versionedQueries);
  if (!kernels) return;
  const host=globalThis as any;
  const bounds=cachedBounds(kernels.bounds,host.__native?.raster?.snapshot);
  host.__threeRTGeometry={...kernels,
    centerTree:versionedQueries?kernels.centerTree:undefined,
    triangleBounds:versionedQueries?kernels.triangleBounds:undefined,
    boxFaces:versionedQueries?kernels.boxFaces:undefined,
    segmentFaces:versionedQueries?kernels.segmentFaces:undefined,
    filterSegments:versionedQueries?kernels.filterSegments:undefined,
    bounds};
  const batch=native.batchCount ? segmentBatch(native,original,onHits) : null;
  if (batch) host.__threeRTCount=batch.begin;
  return {batch,bounds,stats:geometryStats};
}

function plain(object:any,name:string) {
  if (!object || Object.hasOwn(object,name)) return false;
  let proto=Object.getPrototypeOf(object);
  while (proto && !Object.hasOwn(proto,name)) proto=Object.getPrototypeOf(proto);
  return proto && typeof proto[name]==='function' && !Object.getPrototypeOf(proto)?.[name];
}

// r188's Mesh.raycast reads getVertexAttribute directly. A custom position
// can move a hit outside the bounds computed from the raw position array.
function plainVertex(mesh:any) {
  return plain(mesh,'getVertexPosition') && (!('getVertexAttribute' in mesh) || plain(mesh,'getVertexAttribute'));
}

// The planner supplies the guest's own BufferAttribute constructor from
// Three's normal allocation. Custom readers, output formats and overrides
// must continue through the unmodified JS method.
export function vertexNormals(native:any, geometry:any, Attribute:any) {
  const {position:p, normal:n} = geometry.attributes ?? {};
  const i = geometry.index;
  const data = p?.isInterleavedBufferAttribute ? p.data : p;
  const stride = data?.stride ?? 3;
  if (!native?.vertexNormals || !geometry.isBufferGeometry || !p || p.count < 64 ||
      ![p.isBufferAttribute, p.isInterleavedBufferAttribute].some(Boolean) || p.itemSize !== 3 ||
      p.isFloat16BufferAttribute || p.isInstancedBufferAttribute || data.isInstancedInterleavedBuffer ||
      !['getX','getY','getZ'].every(k => plain(p,k)) || !plain(geometry,'normalizeNormals') ||
      !plain(geometry,'getAttribute') || !plain(geometry,'setAttribute') ||
      !Number.isInteger(p.count) || !Number.isInteger(stride) || stride*p.count !== data.array?.length ||
      !Number.isInteger(p.offset ?? 0) || (p.offset ?? 0)<0 || (p.offset ?? 0)+3>stride ||
      i && (!i.isBufferAttribute || i.isInterleavedBufferAttribute || i.normalized || i.itemSize !== 1 ||
        i.count !== i.array?.length || !plain(i,'getX')) ||
      n && (!packed(n) || n.count !== p.count || !plain(n,'setXYZ') ||
        n.array.buffer === data.array.buffer || n.array.buffer === i?.array.buffer)) return false;
  const result = native.vertexNormals(data.array, i?.array ?? null, stride, p.offset ?? 0, p.normalized ? 1 : 0);
  if (!result || result.length !== p.count*3) return false;
  const normal = n ?? new Attribute(result, 3);
  if (n) n.array.set(result);
  else geometry.setAttribute('normal',normal);
  normal.needsUpdate = true;
  return true;
}

function ordinaryTriple(a:any){
  const stride=a?.data?.stride??3,offset=a?.offset??0;
  return !!a&&(a.isBufferAttribute||a.isInterleavedBufferAttribute)&&a.itemSize===3&&
    !a.isFloat16BufferAttribute&&!a.isInstancedBufferAttribute&&!a.data?.isInstancedInterleavedBuffer&&
    Number.isInteger(stride)&&Number.isInteger(offset)&&offset>=0&&offset+3<=stride&&
    a.count*stride===a.array?.length&&plain(a,'getX')&&plain(a,'getY')&&plain(a,'getZ');
}

export function unpackTriples(a:any):Float32Array|undefined {
  if(!ordinaryTriple(a))return;
  if(!a.isInterleavedBufferAttribute&&a.array instanceof Float32Array&&!a.normalized)return a.array;
  const values=(globalThis as any).__native?.mesh?.unpackTriples?.(
    a.array,a.data?.stride??3,a.offset??0,+!!a.normalized);
  if(values instanceof Float32Array&&values.length===a.count*3)return values;
}

// A batch reindexes in order of first use. Keep JS object identities and
// all application-visible buffers intact. The returned views share one
// native allocation, laid out as indices, positions, normals, then vectors.
export function bakeStatic(native:any,p:any,n:any,indices:any,matrix:number[],base:number,vector?:number[]) {
  if(!native?.bakeStatic||!(indices instanceof Uint16Array||indices instanceof Uint32Array)||
      p?.count!==n?.count||matrix.length!==16||vector&&vector.length!==3)return;
  if(!ordinaryTriple(p)||!ordinaryTriple(n))return;
  const transform=new Float64Array(vector?[...matrix,...vector]:matrix);
  const data=native.bakeStatic(p.array,n.array,indices,transform,base,
    p.data?.stride??3,p.offset??0,+!!p.normalized,n.data?.stride??3,n.offset??0,+!!n.normalized);
  if(!(data instanceof Uint32Array))return;
  const start=indices.length,size=(data.length-start)/(vector?3:2);
  if(!Number.isInteger(size)||size<=0||size%3||size>p.count*3)return;
  const floats=(i:number)=>new Float32Array(data.buffer,data.byteOffset+4*(start+i*size),size);
  return {indices:data.subarray(0,start),position:floats(0),normal:floats(1),vector:vector?floats(2):undefined};
}

function packed(position:any) {
  return position?.isBufferAttribute && !position.isInterleavedBufferAttribute && !position.normalized &&
    position.itemSize===3 && position.array instanceof Float32Array &&
    position.count*3===position.array.length && position.count>0 &&
    plain(position,'getX') && plain(position,'getY') && plain(position,'getZ');
}

// matrixWorld is reused by Three and may be edited without a version bump.
// Reuse an inverse only while all source bits and the methods still match.
const inverses=new WeakMap<object,{input:Float64Array;output:number[];invert:Function;clone:Function}>();
function inverseTransform(matrix:any) {
  if (!matrix?.isMatrix4 || !plain(matrix,'invert') || !plain(matrix,'clone')) return;
  const m=matrix.elements;
  if (m.length!==16 || m[3]!==0 || m[7]!==0 || m[11]!==0 || m[15]!==1) return;
  const saved=inverses.get(matrix);
  if (saved&&saved.invert===matrix.invert&&saved.clone===matrix.clone) {
    let i=0;
    while(i<16&&Object.is(saved.input[i],m[i]))i++;
    if(i===16)return saved.output;
  }
  const inverse=matrix.clone().invert().elements;
  if (!(Math.abs(inverse[15]-1)<=1e-10)) return;
  const stretch=(m:number[])=>Math.max(Math.abs(m[0]),Math.abs(m[1]),Math.abs(m[2]),
    Math.abs(m[4]),Math.abs(m[5]),Math.abs(m[6]),Math.abs(m[8]),Math.abs(m[9]),Math.abs(m[10]));
  if (!(stretch(m)*stretch(inverse)<1e4)) return;
  const input=saved?.input??new Float64Array(16);
  input.set(m);
  inverses.set(matrix,{input,output:inverse,invert:matrix.invert,clone:matrix.clone});
  return inverse;
}

// Finish only boolean ray queries with the complete standard r187
// intersection contract. Other material, layer and callback semantics
// keep the original raycaster for every potential hit.
function hitLayout(obj:any,caster:any,reverse:number,counter:number){
  const g=obj?.geometry,s=g?.boundingSphere;
  if(!Number.isSafeInteger(counter)||counter<0||counter>Number.MAX_SAFE_INTEGER-3e6||
      !Number.isInteger(reverse)||reverse<0||reverse>7||!g||!s?.isSphere||
      ![0,1,2].includes(obj.material?.side)||Array.isArray(obj.material)||
      g.drawRange?.start!==0||g.drawRange.count!==Infinity||!ordinaryTriple(g.attributes.position)||
      !obj.intersectsFrustum||!plain(caster.ray,'intersectTriangle')||
      !plain(caster.ray,'intersectBox')||!plain(caster.ray,'intersectSphere')||
      !plain(obj.layers,'test')||!(obj.layers.mask&caster.layers?.mask)||
      !plain(s,'applyMatrix4')||!plain(s,'clone'))return;
  const bound=s.clone().applyMatrix4(obj.matrixWorld);
  const v=new Float64Array(22);
  v.set(obj.matrixWorld.elements);
  v.set([bound.center.x,bound.center.y,bound.center.z,bound.radius,obj.material.side,reverse],16);
  return v;
}

function targetBounds(targets:any,caster:any,raycast:any,config:Float64Array) {
  const obj=targets?.length===1 ? targets[0] : null;
  const geo=obj?.geometry, matrix=obj?.matrixWorld, box=geo?.boundingBox;
  if (!obj?.isMesh || obj.isInstancedMesh || obj.isSkinnedMesh || obj.isBatchedMesh ||
      !geo?.isBufferGeometry || geo.morphAttributes?.position?.length || geo.boundsTree ||
      !geo.boundingSphere || !box?.isBox3 || !matrix?.isMatrix4 || !plain(matrix,'invert') ||
      typeof raycast!=='function' || obj.raycast!==raycast || !plain(obj,'_computeIntersections') ||
      !plainVertex(obj) || !plain(obj.layers,'test') || !plain(caster,'intersectObjects') || !plain(caster,'set') || caster.near!==0) return false;
  const position=geo.attributes?.position;
  if (!position || !plain(position,'getX') ||
      !plain(position,'getY') || !plain(position,'getZ') || !plain(box,'containsPoint')) return false;
  // The native probe verifies the box against the same byte-checked
  // positions as the tree, including normalized interleaved attributes.
  const inverse=inverseTransform(matrix);
  if (!inverse) return false;
  config.set(inverse);
  config[16]=box.min.x;config[17]=box.min.y;config[18]=box.min.z;
  config[19]=box.max.x;config[20]=box.max.y;config[21]=box.max.z;
  return true;
}

export function geometryKernels(native:any,versionedQueries=false) {
  if (!native?.sphere || !native?.endpointFaces) return;
  const config=new Float64Array(22),target=new Float64Array(22);
  const counts:Stats={counted:0,trees:0,primitiveBounds:0,samples:0,kept:0,probes:0,batches:0,batchedRays:0,replays:0,oriented:0,rotations:0,bounds:0,edges:0,faces:0,retained:0,fallbacks:0};
  stats=counts;
  const probes=native.probeFaces && native.probeSegments && native.matches && native.build && native.release
    ? indexedProbes(native,counts,versionedQueries) : undefined;
  const subsets=new WeakMap<object,any[]>();
  function fallback(){counts.fallbacks++;return null;}
  return {
    segments:probes?.segments,
    dispose:probes?.dispose,
    triangleBounds(bvh:any,start:number,count:number,out:any){
      const geo=bvh?.geometry,p=geo?.attributes?.position,index=geo?.index;
      if(!native.triangleBounds||!geo?.isBufferGeometry||bvh._indirectBuffer||!ordinaryTriple(p)||
        index&&(!index.isBufferAttribute||index.itemSize!==1||index.normalized||index.count!==index.array?.length||
          !(index.array instanceof Uint16Array||index.array instanceof Uint32Array)||!plain(index,'getX'))||
        !(out instanceof Float32Array)||out.length%6!==0||!(out.buffer instanceof ArrayBuffer)||Object.hasOwn(out,'set')||!Number.isInteger((out as any).offset)||!Number.isInteger(start)||
        !Number.isInteger(count)||count<1||start<0||start<(out as any).offset||start+count>(out as any).offset+out.length/6||
        start+count>(index?.count??p.count)/3||out.buffer===p.array.buffer||out.buffer===index?.array.buffer)return false;
      const data=native.triangleBounds(p.array,index?.array??null,p.data?.stride??3,p.offset??0,+!!p.normalized,start,count);
      if(!data)return false;
      out.set(data,(start-(out as any).offset)*6);
      counts.primitiveBounds++;
      return true;
    },
    centerTree(bvh:any,bounds:any,start:number,count:number,options:any){
      if(!native.centerTree||!bvh?.geometry?.isBufferGeometry||bvh._indirectBuffer||
          bvh.primitiveBufferStride!==3||options?.strategy!==0||options.onProgress||options.useSharedArrayBuffer||
          options._strictLeafSize!==undefined||!(bounds instanceof Float32Array))return;
      const index=bvh.primitiveBuffer,offset=(bounds as any).offset;
      if(index!==bvh.geometry.index?.array||!(index instanceof Uint16Array||index instanceof Uint32Array)||
          index.length%3!==0||bounds.length%6!==0||index.buffer===bounds.buffer||!(index.buffer instanceof ArrayBuffer)||!(bounds.buffer instanceof ArrayBuffer)||
          ![start,count,offset,options.maxDepth,options.targetLeafSize].every(Number.isSafeInteger)||
          start<offset||offset<0||count<1||start+count>index.length/3||start+count>offset+bounds.length/6||
          options.maxDepth<1||options.maxDepth>64||options.targetLeafSize<1||options.targetLeafSize>65535)return;
      const result=native.centerTree(bounds,index,start,count,offset,options.maxDepth,options.targetLeafSize);
      if(!result)return;
      counts.trees++;
      return result.buffer;
    },
    segmentTargets(pair:object){return subsets.get(pair);},
    filterSegments(pairs:any,source:any,position:any,a:any,b:any,targets:any,caster:any,minimum:number) {
      if(!probes||!Array.isArray(targets)||targets[Symbol.iterator]!==Array.prototype[Symbol.iterator]||!targets.length||a===b||!targets[0]?.isMesh||
          targets.some(mesh=>!mesh||Object.hasOwn(mesh,'raycast'))||
          position!==null&&position!==source?.geometry?.attributes?.position||
          [a,b].some(p=>!p?.isVector3||![position===null?'fromArray':'fromBufferAttribute','applyMatrix4',
            'distanceTo','sub','normalize','divideScalar'].every(k=>plain(p,k))))return pairs;
      return probes.segments(pairs,source,targets,caster,targets[0].raycast,position===null,minimum,subsets);
    },
    boxFaces(position:any,index:any,matrix:any,box:any,...points:any[]) {
      if(!points.length||new Set(points).size!==points.length||points.some(p=>
        !p?.isVector3||p===box?.min||p===box?.max||!plain(p,'fromBufferAttribute')||!plain(p,'applyMatrix4')))return fallback();
      return this.endpoints(position,index,matrix,box);
    },
    segmentFaces(position:any,index:any,matrix:any,box:any,a:any,b:any,targets:any[],caster:any,minimum:number,mask:number,reverse?:number,counter?:number) {
      const obj=targets?.length===1?targets[0]:undefined;
      if(!obj||Object.hasOwn(obj,'raycast')||a===b||[a,b].some(p=>!p?.isVector3||
         p===box?.min||p===box?.max||!['fromBufferAttribute','applyMatrix4','distanceTo','sub','normalize','divideScalar'].every(k=>plain(p,k))))
        return this.boxFaces(position,index,matrix,box,a,b);
      return this.endpoints(position,index,matrix,box,targets,caster,obj.raycast,minimum,mask,reverse,counter);
    },
    rotate(dst:any,dstNormal:any,src:any,normal:any,pivots:any,axes:any,weights:any,scale:number,copyZero=true,math=Math) {
      if(math!==Math||math.sin!==sin||math.cos!==cos)return fallback();
      if (!native.rotateTriples || !(dst instanceof Float32Array) || !(src instanceof Float32Array) ||
          !(pivots instanceof Float32Array) || !Number.isFinite(scale)) return fallback();
      const count=src.length/3;
      // Operate on decoded, tightly packed triples only. Interleaved
      // streams must be unpacked with their actual stride and normalization.
      if (!(normal instanceof Float32Array) || !(dstNormal instanceof Float32Array) ||
          !(axes instanceof Float32Array) || !(weights instanceof Float32Array) ||
          !Number.isInteger(count) || count<1 || weights.length!==count ||
          [dst,normal,dstNormal,pivots,axes].some(v=>v.length!==src.length) ||
          !ArrayBuffer.isView(dst)||!ArrayBuffer.isView(dstNormal)||dst.buffer===dstNormal.buffer||
          !(dst.buffer instanceof ArrayBuffer)||!(dstNormal.buffer instanceof ArrayBuffer)) return fallback();
      for (const v of [src,normal,pivots,axes,weights]) {
        if (!ArrayBuffer.isView(v)||!(v.buffer instanceof ArrayBuffer)||v.buffer===dst.buffer||v.buffer===dstNormal.buffer) return fallback();
      }
      if(!native.rotateTriples(dst,dstNormal,src,normal,pivots,axes,weights,scale,+copyZero))return fallback();
      counts.rotations++;
      return true;
    },
    bounds(geometry:any) {
      const position=geometry?.attributes?.position;
      const sphere=geometry?.boundingSphere;
      if (!sphere?.isSphere || !sphere.center?.isVector3 || !packed(position) ||
          !plain(geometry,'computeBoundingSphere') || !plain(sphere.center,'set') ||
          geometry.morphAttributes?.position?.length) return fallback();
      const result=native.sphere(position.array);
      if (!result) return fallback();
      sphere.center.set(result[0],result[1],result[2]);
      sphere.radius=result[3];
      counts.bounds++;
      return true;
    },
    endpoints(position:any,index:any,matrix:any,box:any,targets?:any,caster?:any,raycast?:any,minimum=1e-7,mask=3,reverse?:number,counter?:number) {
      if (!packed(position) || !index?.isBufferAttribute || index.isInterleavedBufferAttribute ||
          index.normalized || index.itemSize!==1 || index.count!==index.array?.length ||
          !(index.array instanceof Uint16Array || index.array instanceof Uint32Array) || !plain(index,'getX') ||
          !matrix?.isMatrix4 || matrix.elements?.length!==16 || !box?.isBox3 || !plain(box,'containsPoint')) {
        return fallback();
      }
      const {min,max}=box;
      config.set(matrix.elements);
      config[16]=min.x; config[17]=min.y; config[18]=min.z;
      config[19]=max.x; config[20]=max.y; config[21]=max.z;
      const oriented=targetBounds(targets,caster,raycast,target);
      const hit=oriented&&reverse!==undefined&&counter!==undefined?
        hitLayout(targets[0],caster,reverse,counter):undefined;
      const narrow=oriented ? probes?.faces(position,index,config,target,targets[0],minimum,mask,hit) : null;
      if(narrow?.counted)counts.counted+=narrow.counted;
      const result=narrow??probes?.boxFaces(position,index,config)??native.endpointFaces(position.array,index.array,config);
      if (!result) return fallback();
      if (narrow) counts.oriented++;
      counts.edges++;
      counts.faces+=index.count/3;
      counts.retained+=result.length;
      return result;
    }
  };
}

export function segmentBatch(native:any,original:Function,onHits:(n:number)=>void) {
  const slots:any[]=[];
  let active:any=null, owner:any;
  let used=0,busy=false;
  const info=stats!;
  function begin(targets:any[],caster:any,registered:any) {
    if (active || busy || !native.batchCount || typeof registered!=='function' || !Array.isArray(targets) ||
        !targets.length || targets.length>8 || !plain(caster,'intersectObjects') || !plain(caster,'set') ||
        !plain(caster.ray,'intersectTriangle') || !plain(caster.ray.origin,'distanceTo')) return;
    for(const mesh of targets) {
      const geo=mesh?.geometry;
      if(!mesh?.isMesh || mesh.raycast!==registered || mesh.isSkinnedMesh || mesh.isBatchedMesh ||
          mesh.isInstancedMesh || !plain(mesh,'_computeIntersections') || !plain(mesh.layers,'test') ||
          mesh.material?.side!==2 || geo?.boundsTree || geo?.morphAttributes?.position?.length ||
          !geo?.boundingSphere || !packed(geo.attributes?.position) ||
          !plainVertex(mesh) || !(geo.index?.array instanceof Uint16Array) ||
          !plain(geo.index,'getX')) return;
      for (const attr of [geo.attributes.uv,geo.attributes.uv1,geo.attributes.normal]) {
        if (attr && (!plain(attr,'getX') || !plain(attr,'getY') || !plain(attr,'getZ'))) return;
      }
    }
    active=targets;
    owner=caster;
    used=0;
    info.batches++;
    return finish;
  }
  function add(obj:any,caster:any,ray:any,entry:any) {
    if(caster!==owner || active.indexOf(obj)<0)return false;
    let i=0;
    while(i<used&&slots[i].object!==obj)++i;
    const slot=slots[i]??={data:new Float64Array(16+32*11)};
    const a=slot.data;
    if(i===used) {
      used++;
      slot.id=entry.id;
      slot.object=obj;
      slot.end=16;
      a.set(obj.matrixWorld.elements);
    }
    const k=slot.end;
    if(slot.id!==entry.id || k===a.length)return false;
    const o=ray.origin,d=ray.direction,x=caster.ray.origin;
    a[k]=o.x;a[k+1]=o.y;a[k+2]=o.z;
    a[k+3]=d.x;a[k+4]=d.y;a[k+5]=d.z;
    a[k+6]=x.x;a[k+7]=x.y;a[k+8]=x.z;
    a[k+9]=caster.near;a[k+10]=caster.far;
    slot.end+=11;
    info.batchedRays++;
    return true;
  }
  function finish() {
    if (!active) return 0;
    busy=true;
    const caster=owner;
    active=owner=null;
    let total=0;
    try {
      for(let i=0;i<used;++i){
        const {id,object,end,data}=slots[i],geo=object.geometry;
        const result=native.batchCount(id,geo.attributes.position.array,geo.index.array,data.subarray(0,end));
        if(result!=null){total+=result;continue;}
        info.replays++;
        const temp={ray:caster.ray.clone(),near:0,far:0},local=caster.ray.clone(),hits:any[]=[];
        for(let k=16;k<end;k+=11) {
          local.origin.fromArray(data,k); local.direction.fromArray(data,k+3);
          temp.ray.origin.fromArray(data,k+6); temp.near=data[k+9];temp.far=data[k+10];
          original.call(object,temp,hits,local);
        }
        total+=hits.length;
      }
    } finally {
      for(let i=0;i<used;i++)slots[i].object=null;
      busy=false;
    }
    onHits(total);
    return total;
  }
  return {begin,add,get active(){return active!==null;}};
}

function indexedProbes(native:any,counts:Stats,versioned:boolean) {
  const slots=new WeakMap<object,any>();
  const limit=16;
  const ring:number[]=[];
  const matrices=new Float64Array(17*limit);
  let cursor=0,packet=0;
  const transform=new Float64Array(16);
  let rays=new Float64Array(0),indices=new Uint32Array(0);

  function tree(p:any,idx:any,object?:any) {
    if (!p || p.itemSize!==3 || p.isFloat16BufferAttribute ||
        !(p.isBufferAttribute||p.isInterleavedBufferAttribute) ||
        !plain(p,'getX') || !plain(p,'getY') || !plain(p,'getZ') ||
        !idx?.isBufferAttribute || idx.normalized || idx.itemSize!==1 || !plain(idx,'getX') ||
        !(idx.array instanceof Uint16Array || idx.array instanceof Uint32Array)) return 0;
    const stride=p.isInterleavedBufferAttribute?p.data.stride:3;
    const offset=p.isInterleavedBufferAttribute?p.offset:0;
    const raw=p.array;
    if (!(raw instanceof Float32Array || raw instanceof Uint16Array || raw instanceof Int16Array) ||
        !Number.isInteger(stride) || !Number.isInteger(offset) || offset<0 || offset+3>stride || stride>256 ||
        p.count*stride!==raw.length || idx.count!==idx.array.length) return 0;
    const geo=object?.geometry;
    const morphs=geo?.morphAttributes?.position;
    let pose:any,weight=0,relative=0;
    if (morphs?.length) {
      const weights=object.morphTargetInfluences;
      if (morphs.length!==1 || !Number.isFinite(weights?.[0])) return 0;
      weight=weights[0];
      if (weight!==0) {
        if (geo.boundsTree || !packed(morphs[0]) || morphs[0].count!==p.count) return 0;
        pose=morphs[0].array;
        relative=geo.morphTargetsRelative?1:0;
      }
    }
    // A reviewed, read-only query can trust Three's needsUpdate contract
    // for *all* its source views. Unreviewed buffers can change in place
    // without a version bump and still need byte-for-byte validation.
    const pv=(p.data??p).version,iv=idx.version;
    const morph=pose?morphs[0]:null,mv=morph?.version??0;
    const canReuse=versioned&&Number.isSafeInteger(pv)&&Number.isSafeInteger(iv)&&
      (!morph||Number.isSafeInteger(morph.version));
    const old=slots.get(p);
    if (old?.id && old.id===ring[old.at]) {
      if (old.pose===pose && pose && old.weight!==weight && old.relative===relative) {
        if (old.packet===packet) return 0;
        if (native.pose?.(old.id,weight)) old.weight=weight;
      }
      old.packet=packet;
      if (old.indices===idx.array && old.pose===pose && old.weight===weight && old.relative===relative &&
          old.raw===raw && old.stride===stride && old.offset===offset && old.norm===p.normalized) {
        if(canReuse&&old.pv===pv&&old.idx===idx&&old.iv===iv&&old.morph===morph&&old.mv===mv)
          return old.id;
        if(native.matches(old.id,raw,idx.array,pose??null)){
          Object.assign(old,{pv,idx,iv,morph,mv});
          return old.id;
        }
      }
      native.release(old.id);
      ring[old.at]=0;
    }
    const at=cursor;
    cursor=(cursor+1)%limit;
    if (ring[at]) native.release(ring[at]);
    const id=pose?native.build(raw,idx.array,stride,offset,p.normalized?1:0,pose,weight,relative)
      :native.build(raw,idx.array,stride,offset,p.normalized?1:0);
    ring[at]=id;
    slots.set(p,{id,at,packet,pv,idx,iv,morph,mv,raw,indices:idx.array,stride,offset,norm:p.normalized,pose,weight,relative});
    return id;
  }

  function faces(p:any,index:any,config:Float64Array,target:Float64Array,mesh:any,minimum:number,mask:number,hit?:Float64Array) {
    ++packet;
    const src=tree(p,index),dst=tree(mesh.geometry.attributes.position,mesh.geometry.index);
    if (!src || !dst) return null;
    const result=hit?native.probeFaces(src,dst,config,target,minimum,mask,hit):native.probeFaces(src,dst,config,target,minimum,mask);
    if (result) counts.probes++;
    return result;
  }

  function boxFaces(position:any,index:any,config:Float64Array) {
    if(!native.boxFaces||index.count<1024)return;
    const src=tree(position,index);
    if(!src)return;
    const result=native.boxFaces(src,config);
    return result;
  }

  function segments(pairs:any[],source:any,targets:any[],caster:any,method:Function,direct=false,minimum=direct?0:1e-7,subsets?:WeakMap<object,any[]>) {
    const p=source?.geometry?.attributes?.position;
    if (!Array.isArray(pairs) || pairs[Symbol.iterator]!==Array.prototype[Symbol.iterator] || pairs.length<4 || pairs.length>4096 ||
        !Array.isArray(targets) || !targets.length || targets.length>limit ||
        !plain(caster,'intersectObjects') || caster.near!==0 || !plain(caster,'set') ||
        !plain(caster.ray,'intersectTriangle') || typeof method!=='function' ||
        (!direct && (!plain(p,'getX') || !plain(p,'getY') || !plain(p,'getZ'))) ||
        !source?.matrixWorld?.isMatrix4 || !source.position?.isVector3 ||
        !plain(source.position,direct?'fromArray':'fromBufferAttribute') || !plain(source.position,'applyMatrix4')) return pairs;
    ++packet;
    let n=0;
    for (const obj of targets) {
      const geo=obj?.geometry;
      if (!obj?.isMesh || obj.isSkinnedMesh || obj.isInstancedMesh || obj.isBatchedMesh ||
          obj.raycast!==method || !geo?.isBufferGeometry || !plainVertex(obj) ||
          !plain(obj,'_computeIntersections') || !plain(obj.layers,'test') ||
          geo.boundsTree && (geo.boundsTree.geometry!==geo || Object.hasOwn(geo.boundsTree,'raycastObject3D'))) {
        return pairs;
      }
      const inverse=inverseTransform(obj.matrixWorld);
      if (!inverse) return pairs;
      const id=tree(geo.attributes.position,geo.index,obj);
      if (!id) return pairs;
      matrices[n++]=id;
      matrices.set(inverse,n);
      n+=16;
    }
    // Send local coordinates or just the index pairs. The native loop
    // gathers interleaved components and applies matrixWorld in f64.
    const m=source.matrixWorld.elements;
    if(m?.length!==16||m[3]!==0||m[7]!==0||m[11]!==0||m[15]!==1)return pairs;
    transform.set(m);
    const iter:typeof Symbol.iterator=Symbol.iterator,normal=Array.prototype[iter],array=Array.isArray;
    let ids;
    if(direct){
      if(rays.length<6*pairs.length)rays=new Float64Array(6*pairs.length);
      let k=0;
      for(let i=0;i<pairs.length;i++){
        const pair=pairs[i];
        if(!array(pair)||pair.length!==2||pair[iter]!==normal)return pairs;
        for(let j=0;j<2;j++){
          const v=pair[j];
          if(!array(v)||v.length!==3||
             typeof v[0]!=='number'||typeof v[1]!=='number'||typeof v[2]!=='number')return pairs;
          rays[k++]=v[0]; rays[k++]=v[1]; rays[k++]=v[2];
        }
      }
      ids=native.probeSegments(rays.subarray(0,k),matrices.subarray(0,n),minimum,transform);
    }else{
      if(!ordinaryTriple(p)||p.count>0xffffffff)return pairs;
      const count=p.count;
      if(indices.length<2*pairs.length)indices=new Uint32Array(2*pairs.length);
      let k=0;
      for(let i=0;i<pairs.length;i++){
        const pair=pairs[i];
        if(!array(pair)||pair.length!==2||pair[iter]!==normal)return pairs;
        const a=pair[0],b=pair[1];
        // Validate as unsigned before writing the packet. Coercing a guest
        // object here could invoke valueOf outside the original loop.
        if(typeof a!=='number'||typeof b!=='number'||a!==(a>>>0)||b!==(b>>>0)||a>=count||b>=count)return pairs;
        indices[k++]=a; indices[k++]=b;
      }
      ids=native.probeSegments(indices.subarray(0,k),matrices.subarray(0,n),minimum,transform,
        p.array,p.data?.stride??3,p.offset??0,+!!p.normalized);
    }
    if (!ids) return pairs;
    counts.samples+=pairs.length;
    counts.kept+=ids.length;
    const out=new Array(ids.length);
    for(let i=0;i<ids.length;i++){
      const pair=pairs[ids[i]&0xffff],mask=ids[i]>>>16;
      if(!subsets||mask===(1<<targets.length)-1){out[i]=pair;continue;}
      // Preserve order, duplicates, endpoint identity and guest-owned pairs.
      const selected:any[]=[];
      for(let j=0;j<targets.length;j++)if(mask&(1<<j))selected.push(targets[j]);
      const row=[pair[0],pair[1]];
      subsets.set(row,selected);
      out[i]=row;
    }
    return out;
  }

  function dispose() {
    for (const id of ring) if (id) native.release(id);
    ring.length=cursor=0;
  }
  return {faces,boxFaces,segments,dispose};
}
