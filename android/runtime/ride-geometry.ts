// GPU-only index ordering, instance selection and partial uploads. The meshes
// still own their original geometry for animation and picking.
import {BufferAttribute} from "three/src/core/BufferAttribute.js";
import {instanceRanges} from "../../raster/js/programs.ts";

type Index = Uint16Array | Uint32Array;
type Reordered = { indices: Index; before: number; after: number };
type Stats = {
  checked:number; reordered:number; indices:number; buildMs:number; errors:number;
  estimatedMissesBefore:number; estimatedMissesAfter:number;
  writes:number; skipped:number; sourceBytes:number; uploadedBytes:number;
  testedInstances:number; skippedIndices:number;
};
const profiles = new WeakMap<object,Stats>();
export function rideGeometryStats(renderer:object) {
  const data=profiles.get(renderer);
  return data && {...data,buildMs:Math.round(data.buildMs)};
}

// The stands' perimeter rail and tree batches can straddle the entire
// camera even when nearly all of their instances are behind it. Keep the
// same matrices, shader instance indices and draw order. Only the display
// camera uses these ranges. Offscreen and shadow passes keep all casters.
type BatchBounds = {
  source:Float32Array; count:number; x:number; y:number; z:number; radius:number; data:Float64Array;
};

// Transform the sphere centre and cache the six independent coefficients
// of r² A Aᵀ for each static instance transform A. A plane with normal n
// intersects the transformed sphere up to distance r |Aᵀn|. This works
// under shear and nonuniform scaling, without normalizing the clip planes.
function batchBounds(source:Float32Array,count:number,sphere:any):BatchBounds|undefined {
  const {x,y,z}=sphere.center, radius=sphere.radius;
  const data=new Float64Array(count*9), r2=(radius+.2)**2;
  for (let i=0;i<count;i++) {
    const t=i*16,k=i*9;
    if (source[t+3]!==0 || source[t+7]!==0 || source[t+11]!==0 || source[t+15]!==1) return;
    for (let row=0;row<3;row++) {
      const u=t+row,w=t+(row+1)%3;
      const a=source[u],b=source[u+4],c=source[u+8];
      data[k+row]=a*x+b*y+c*z+source[u+12];
      data[k+row+3]=r2*(a*a+b*b+c*c);
      data[k+row+6]=2*r2*(a*source[w]+b*source[w+4]+c*source[w+8]);
    }
  }
  return {source,count,x,y,z,radius,data};
}

type CrowdBounds = {
  source:Float32Array; count:number; bx:number; by:number; bz:number; br2:number; centers:Float64Array;
};

function crowdBounds(source:Float32Array,count:number):CrowdBounds|undefined {
  if (source.length<count*4) return;
  const centers=new Float64Array(count*4);
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  for (let i=0;i<count;i++) {
    const t=i*4;
    const x=source[t],y=source[t+1],z=source[t+2],size=source[t+3];
    if (!Number.isFinite(x+y+z+size) || size<0) return;
    const cy=y+size*0.9, r=size*2.2+0.5;
    centers[t]=x; centers[t+1]=cy; centers[t+2]=z; centers[t+3]=r*r;
    if (x-r<minX) minX=x-r;
    if (x+r>maxX) maxX=x+r;
    if (cy-r<minY) minY=cy-r;
    if (cy+r>maxY) maxY=cy+r;
    if (z-r<minZ) minZ=z-r;
    if (z+r>maxZ) maxZ=z+r;
  }
  const bx=0.5*(minX+maxX), by=0.5*(minY+maxY), bz=0.5*(minZ+maxZ);
  let br=0;
  for (let i=0;i<count;i++) {
    const t=i*4;
    const dx=centers[t]-bx, dy=centers[t+1]-by, dz=centers[t+2]-bz;
    const d=Math.sqrt(dx*dx+dy*dy+dz*dz)+Math.sqrt(centers[t+3]);
    if (d>br) br=d;
  }
  return {source,count,bx,by,bz,br2:(br+0.25)**2,centers};
}

function installInstanceRanges(backend:any,stats:Stats,game:any) {
  if (backend[instanceRanges]) return;
  // This revision disables whole-batch frustum tests on its perimeter
  // trees. The leaves and trunks have static instance matrices and no
  // vertex displacement. Only the renderer tests individual instances.
  const trees=game.revision?.modules?.[game.entry]?.sha256===
    "74c1c2e13f4d9794438b6124df3f8d98a8beab5afbc532a7753541d423f7b4fd";
  const planes=new Float64Array(24);
  const norm2=new Float64Array(6);
  const pairs=new Uint32Array(16);
  const runs=Array.from({length:9},(_,i)=>pairs.subarray(0,2*i));
  const span=new Uint32Array(2);
  const cached=new WeakMap<object,BatchBounds>();
  const crowds=new WeakMap<object,CrowdBounds>();
  let matrix:any;
  const ambientDust=Uint32Array.of(0,24);
  backend[instanceRanges]=function(ro:any,draw:any) {
    const {object:o,geometry:g,material:m,context:ctx,camera}=ro;
    const n=draw.instanceCount;
    if (trees && o.isMesh && !o.isInstancedMesh && o.renderOrder===10 &&
        m?.transparent===true && m.depthWrite===false && !ctx.renderTarget &&
        g?.attributes?.iPos?.isInstancedBufferAttribute && n>24) {
      stats.testedInstances+=n;
      stats.skippedIndices+=(n-24)*draw.vertexCount;
      return ambientDust;
    }
    if (trees && o.isMesh && !o.isInstancedMesh && o.name==="crowd" && !o.frustumCulled &&
        !ctx.renderTarget && !ctx.occlusionQueryCount && camera?.isPerspectiveCamera && !camera.isArrayCamera &&
        g?.attributes?.iPos?.isInstancedBufferAttribute && g.attributes.iPos.itemSize===4 &&
        g.attributes.iPos.version===0 && g.attributes.iPos.array instanceof Float32Array && n>=8) {
      const src=g.attributes.iPos.array;
      let cb=crowds.get(o);
      if (!cb || cb.source!==src || cb.count!==n) {
        cb=crowdBounds(src,n);
        if (cb) crowds.set(o,cb);
      }
      if (cb) {
        matrix??=camera.projectionMatrix.clone();
        const v=matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
          .multiply(o.matrixWorld).elements;
        for (let j=0,k=0;k<6;k++) {
          const s=k%2===0?1:-1, row=k>>1;
          const X=v[3]+s*v[row], Y=v[7]+s*v[4+row], Z=v[11]+s*v[8+row], W=v[15]+s*v[12+row];
          planes[j++]=X; planes[j++]=Y; planes[j++]=Z; planes[j++]=W;
          norm2[k]=X*X+Y*Y+Z*Z;
        }
        let allInside=true;
        for (let k=0,p=0;k<6;k++,p+=4) {
          const d=cb.bx*planes[p]+cb.by*planes[p+1]+cb.bz*planes[p+2]+planes[p+3];
          const lim=cb.br2*norm2[k];
          if (d<0 && d*d>lim) {
            stats.testedInstances+=n;
            stats.skippedIndices+=n*draw.vertexCount;
            return runs[0];
          }
          if (d<0 || d*d<=lim) allInside=false;
        }
        if (allInside) return;
        const {centers}=cb;
        let len=0,kept=0,inside=false,overflow=false,firstVis=-1,lastVis=-1;
        for (let i=0;i<n;i++) {
          const t=i*4;
          const cx=centers[t],cy=centers[t+1],cz=centers[t+2],r2=centers[t+3];
          let vis=true;
          for (let k=0,p=0;k<6;k++,p+=4) {
            const d=cx*planes[p]+cy*planes[p+1]+cz*planes[p+2]+planes[p+3];
            if (d<0 && d*d>r2*norm2[k]) { vis=false; break; }
          }
          if (vis) {
            if (firstVis<0) firstVis=i;
            lastVis=i;
            if (!inside) {
              if (len===pairs.length) overflow=true;
              else { pairs[len++]=i; pairs[len++]=0; }
            }
            if (!overflow) pairs[len-1]++;
            kept++;
          }
          inside=vis;
        }
        stats.testedInstances+=n;
        if (!kept) {
          stats.skippedIndices+=n*draw.vertexCount;
          return runs[0];
        }
        if (!overflow) {
          const skipped=(n-kept)*draw.vertexCount;
          if (skipped<96) return;
          stats.skippedIndices+=skipped;
          return runs[len/2];
        }
        const spanCount=lastVis-firstVis+1;
        if (n-spanCount<16) return;
        stats.skippedIndices+=(n-spanCount)*draw.vertexCount;
        span[0]=firstVis; span[1]=spanCount;
        return span;
      }
    }
    const tree=o.name==='tree-leaves' || m.name==='bark';
    if (!o.isInstancedMesh || n!==o.count || n<12 || n>64 || draw.vertexCount<200 ||
        !(tree || m.name==='red-paint') || (!o.frustumCulled && !(tree&&trees)) ||
        ctx.renderTarget || ctx.occlusionQueryCount || !camera?.isPerspectiveCamera || camera.isArrayCamera ||
        m.transparent || m.stencilWrite || m.displacementMap || m.positionNode || m.vertexNode ||
        m.isShaderMaterial || o.morphTexture || o.isSkinnedMesh || g.attributes.position?.version!==0 ||
        !g.boundingSphere || o.instanceMatrix?.version!==0 || o.instanceMatrix.itemSize!==16) return;
    const a=o.instanceMatrix.array;
    if (!(a instanceof Float32Array) || a.length<n*16) return;
    const {center,radius}=g.boundingSphere;
    if (!(radius>=0 && Number.isFinite(radius))) return;
    let bounds=cached.get(o);
    if (!bounds || bounds.source!==a || bounds.count!==n || bounds.radius!==radius ||
        bounds.x!==center.x || bounds.y!==center.y || bounds.z!==center.z) {
      bounds=batchBounds(a,n,g.boundingSphere);
      if (!bounds) return;
      cached.set(o,bounds);
    }
    // Clip planes in the batch's local frame. The wider -w..w depth
    // interval is conservative for WebGPU's 0..w and reversed depth too.
    matrix??=camera.projectionMatrix.clone();
    const v=matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
      .multiply(o.matrixWorld).elements;
    for (let j=0,k=0;k<6;k++) for (let p=0;p<16;p+=4)
      planes[j++]=v[p+3]+(k%2===0?1:-1)*v[p+(k>>1)];

    // The cached radii include a margin for float rounding and foliage edges.
    const {data}=bounds;
    let len=0,kept=0,inside=false;
    for (let i=0;i<n;i++) {
      const t=i*9;
      let visible=true;
      for (let p=0;p<24;p+=4) {
        const X=planes[p],Y=planes[p+1],Z=planes[p+2];
        const d=data[t]*X+data[t+1]*Y+data[t+2]*Z+planes[p+3];
        if (d>=0) continue;
        const extent2=X*(data[t+3]*X+data[t+6]*Y)+Y*(data[t+4]*Y+data[t+7]*Z)+Z*(data[t+5]*Z+data[t+8]*X);
        if (d*d>extent2+1e-10) { visible=false; break; }
      }
      if (visible) {
        if (!inside) {
          if (len===pairs.length) return; // avoid splitting a fragmented draw
          pairs[len++]=i;
          pairs[len++]=0;
        }
        pairs[len-1]++;
        kept++;
      }
      inside=visible;
    }
    stats.testedInstances+=n;
    const skipped=(n-kept)*draw.vertexCount;
    if (skipped<512) return;
    stats.skippedIndices+=skipped;
    return runs[len/2];
  };
}

// Only used by the opt-in rapid profile for this ride. A single GPU index
// stream is shared by the scene and shadow pass. Keep joint and UV penalties
// on deforming meshes. Permit seam collapses only for the static grandstand,
// whose repeated planar panels otherwise keep nearly the full index count.
export function rideBudget(object:any, g:any) {
  if (!g.index || object?.isInstancedMesh) return;
  const {skinWeight,skinIndex,normal,uv}=g.attributes;
  if (object?.isSkinnedMesh && skinWeight && skinIndex && g.index.count>=30000) {
    return {ratio:.23,tolerance:.004,permissive:false};
  }
  if (object?.name==="bleachers" && object.isMesh && !object.isSkinnedMesh &&
      normal && uv && !skinWeight && !skinIndex && g.index.count===28896) {
    return {ratio:.38,tolerance:.003,permissive:true};
  }
}

// Linear-time fan traversal using the Tipsify heuristic. Finish low-valence
// vertices before their transforms are evicted. Evaluate both orderings with
// the same 16-entry FIFO model. These estimates are not hardware counters.
export function orderTriangles(src:Index,vertices:number):Reordered|undefined {
  const cache=16;
  const length=src.length;
  if (!Number.isInteger(vertices) || vertices<3 || vertices>300000 || !length || length%3 || length>600000) return;
  const live=new Uint32Array(vertices);
  const stamps=new Uint32Array(vertices);
  let clock=cache+1, unique=0;
  for (let i=0;i<length;i++) {
    const v=src[i];
    if (v>=vertices) return;
    if (!live[v]++) unique++;
    if (clock-stamps[v]>cache) stamps[v]=clock++;
  }
  const before=clock-cache-1;
  if (unique>=before*.9) return;

  // Adjacency is a compact list of triangle offsets for each vertex.
  const offsets=new Uint32Array(vertices+1);
  for (let v=0;v<vertices;v++) offsets[v+1]=offsets[v]+live[v];
  const adjacency=new Uint32Array(length);
  live.fill(0);
  for (let i=0;i<length;i+=3) for (let k=0;k<3;k++) {
    const v=src[i+k];
    adjacency[offsets[v]+live[v]++]=i;
  }

  const emitted=new Uint8Array(length/3);
  const stack=new Uint32Array(length);
  const indices=vertices<=65535 ? new Uint16Array(length) : new Uint32Array(length);
  stamps.fill(0);
  clock=cache+1;
  let v=src[0], cursor=0, next=0, top=0;
  while (cursor<length) {
    const start=top;
    for (let i=offsets[v];i<offsets[v+1];i++) {
      const tri=adjacency[i];
      if (emitted[tri/3]) continue;
      emitted[tri/3]=1;
      for (let j=tri;j<tri+3;j++) {
        const w=src[j];
        indices[cursor++]=w;
        live[w]--;
        stack[top++]=w;
        if (clock-stamps[w]>cache) stamps[w]=clock++;
      }
    }
    if (cursor===length) break;
    v=-1;
    let best=-1;
    for (let i=start;i<top;i++) {
      const w=stack[i];
      if (!live[w]) continue;
      const age=clock-stamps[w];
      const priority=age+live[w]*2<=cache ? age : 0;
      if (priority>best) { v=w; best=priority; }
    }
    while (v<0 && top>0) {
      const w=stack[--top];
      if (live[w]) v=w;
    }
    if (v<0) {
      // Another connected component. Advance the scan only once overall.
      while (next<vertices && !live[next]) next++;
      if (next===vertices) return;
      v=next;
    }
  }
  const after=clock-cache-1;
  if (after<before*.9) return {indices,before,after};
}

function eligible(ro:any,stream:any) {
  const {object,geometry:g,material:m}=ro;
  if (!object?.isSkinnedMesh || !stream || stream===g.index || stream.count<10000 ||
      stream.itemSize!==1 || stream.usage!==35044 || stream.count!==stream.array?.length ||
      !(stream.array instanceof Uint16Array || stream.array instanceof Uint32Array)) return false;
  if (ro.group || !g.index || g.groups.length || g.indirect || g.drawRange.start!==0 ||
      g.drawRange.count<g.index.count || g.attributes.position?.usage!==35044 ||
      !g.attributes.skinIndex || !g.attributes.skinWeight) return false;
  return m && !m.isShaderMaterial && !m.wireframe && !m.transparent && !m.transmission &&
    m.opacity===1 && m.depthWrite && m.depthTest && m.blending===1 &&
    !m.stencilWrite && !m.alphaTest && !m.alphaHash && !m.alphaToCoverage;
}

function installIndexOrder(manager:any,stats:Stats) {
  type Level={version:number; optimized?:BufferAttribute};
  const cache=new WeakMap<object,Level>();
  const original=manager.getIndex;
  manager.getIndex=function(ro:any) {
    const stream=original.call(this,ro);
    if (!eligible(ro,stream)) return stream;
    const level=cache.get(stream);
    if (level) return level.version===stream.version && level.optimized ? level.optimized : stream;
    const record:Level={version:stream.version};
    cache.set(stream,record);
    const start=performance.now();
    stats.checked++;
    try {
      const g=ro.geometry;
      const result=orderTriangles(stream.array,g.attributes.position.count);
      if (!result) return stream;
      const optimized=new BufferAttribute(result.indices,1);
      // r187 can skip updateAttributes on an already compiled render object.
      // Prime the selected index as the LOD layer does on a cache transition.
      manager.updateAttribute(optimized,2);
      const dispose=()=>{
        manager.attributes.delete(optimized);
        cache.delete(stream);
        g.removeEventListener("dispose",dispose);
      };
      g.addEventListener("dispose",dispose);
      record.optimized=optimized;
      stats.indices+=stream.count;
      stats.estimatedMissesBefore+=result.before;
      stats.estimatedMissesAfter+=result.after;
      stats.reordered++;
      return optimized;
    } catch {
      stats.errors++;
      return stream;
    } finally {
      stats.buildMs+=performance.now()-start;
    }
  };
}

// r187 uploads DynamicDrawUsage every render, including an unchanged shadow
// pass. These arrays belong to the title's CPU-updated rope and particles.
// Compare exact words (including signed zeros) even when version did not move.
// Leave user-defined update ranges, packed data and GPU-written buffers alone.
function installDynamicUploads(backend:any,stats:Stats) {
  const update=backend.updateAttribute;
  if (!update || !backend.get) return;
  const vertexOnly=0x20|0x04|0x08; // VERTEX | COPY_SRC | COPY_DST
  type Snapshot={target:object; view:Uint32Array; prior:Uint32Array};
  const snapshots=new WeakMap<object,Snapshot>();
  backend.updateAttribute=function(a:any) {
    const array=a?.array;
    if (!a?.isBufferAttribute || a.usage!==35048 || a.isInterleavedBufferAttribute ||
        a.isStorageBufferAttribute || a.isStorageInstancedBufferAttribute ||
        !(array instanceof Float32Array) || !(array.buffer instanceof ArrayBuffer) ||
        array.length<256 || array.length>8192 ||
        a.updateRanges?.length!==0) {
      snapshots.delete(a);
      return update.call(this,a);
    }
    const data=this.get(a), target=data?.buffer;
    if (!target || data._paddedItemSize || target.usage!==vertexOnly ||
        target.mapState!=="unmapped" || target._destroyed || target.size!==array.byteLength) {
      snapshots.delete(a);
      return update.call(this,a);
    }
    stats.writes++;
    stats.sourceBytes+=array.byteLength;
    const snapshot=snapshots.get(a);
    if (!snapshot || snapshot.target!==target || snapshot.view.buffer!==array.buffer ||
        snapshot.view.byteOffset!==array.byteOffset || snapshot.view.length!==array.length) {
      update.call(this,a);
      const view=new Uint32Array(array.buffer,array.byteOffset,array.length);
      snapshots.set(a,{target,view,prior:view.slice()});
      stats.uploadedBytes+=array.byteLength;
      return;
    }
    const {view,prior}=snapshot;
    let start=0,end=view.length;
    while (start<end && view[start]===prior[start]) start++;
    if (start===end) { stats.skipped++; return; }
    while (end>start && view[end-1]===prior[end-1]) end--;
    this.device.queue.writeBuffer(target,start*4,array,start,end-start);
    // The unchanged prefix and suffix are also identical. Copying one full
    // typed array avoids per-draw views and allocation on JavaScriptCore.
    prior.set(view);
    stats.uploadedBytes+=(end-start)*4;
  };
}

// Install after installLOD so we consume its current level, including its
// invalidation and first-frame bind-pose rebuild logic.
export function installRideGeometry(renderer:any,boot:any) {
  if (boot?.game?.trial!=="bull" || !["mobile","rapid"].includes(boot.preset) ||
      boot.tune==="stock" || !renderer.backend?.isWebGPUBackend || profiles.has(renderer)) return;
  const stats:Stats={checked:0,reordered:0,indices:0,buildMs:0,errors:0,
    estimatedMissesBefore:0,estimatedMissesAfter:0,writes:0,skipped:0,sourceBytes:0,uploadedBytes:0,
    testedInstances:0,skippedIndices:0};
  if (boot.preset==="rapid") installInstanceRanges(renderer.backend,stats,boot.game);
  profiles.set(renderer,stats);
  if (boot.diagnostic && typeof renderer.render==="function") {
    const render=renderer.render;
    let next=0, reports=0;
    renderer.render=function(...args:any[]) {
      const result=render.apply(this,args);
      const host=globalThis as any;
      if (reports<5 && host.__trial?.phase==="active" && performance.now()>=next) {
        next=performance.now()+4000;
        reports++;
        host.__androidPost?.(JSON.stringify({type:"diagnostic",rideGeometry:rideGeometryStats(this)}));
      }
      return result;
    };
  }
  const init=renderer.init;
  let installed=false;
  renderer.init=async function(...args:any[]) {
    const result=await init.apply(this,args);
    const manager=this._geometries;
    if (!installed && manager?.getIndex && manager.updateAttribute && manager.attributes?.delete) {
      installed=true;
      installIndexOrder(manager,stats);
      installDynamicUploads(this.backend,stats);
    }
    return result;
  };
}
