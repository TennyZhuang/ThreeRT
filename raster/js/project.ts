// r187 StandardDrawingPipeline adapter. Three owns the object graph, animation,
// material nodes and callback lifetimes. Native owns the retained world-space
// bounds, visibility, camera depths and default draw order.
const HEADER=32, OUTPUT=3, ROW=28, LIMIT=65536;
type Project=(io:Float64Array)=>number;
type Item={
  slot:number; previous:Float64Array; object:any; material:any; geometry:any;
  group:any; clip:any; worldVer?:number; parts?:Item[];
};
type Profile={
  passes:number; candidates:number; updated:number; projected:number; culled:number;
  sorted:number; reused:number; passthrough:number; custom:number; errors:number;
};
const profiles=new WeakMap<object,Profile>();
export function projectionStats(renderer:object) {
  const profile=profiles.get(renderer);
  return profile && {...profile};
}

// Bundled titles have their own Mesh, Line, Points and Sprite constructors.
// Accept the stock method on a direct Object3D subclass. Preserve any instance
// or derived-class override, calling it in the original traversal order.
function builtInCulling(object:any) {
  if (Object.hasOwn(object,"intersectsFrustum")) return false;
  let owner=Object.getPrototypeOf(object);
  while (owner && !Object.hasOwn(owner,"intersectsFrustum")) owner=Object.getPrototypeOf(owner);
  const parent=owner && Object.getPrototypeOf(owner);
  return parent && Object.hasOwn(owner,"raycast") && Object.hasOwn(parent,"traverse") &&
    Object.hasOwn(parent,"updateMatrixWorld");
}

export function installProjection(renderer:any,boot:any) {
  const host=globalThis as any;
  const raster=host.__native?.raster;
  if (!raster?.createProjection || boot?.tune==="stock" || boot?.tune==="bridge" || profiles.has(renderer)) return;
  const pipeline=renderer.drawingPipeline;
  if (!pipeline || typeof pipeline.project!=="function" || !pipeline._projScreenMatrix ||
      !pipeline._frustum?.planes || typeof pipeline.pushRenderItem!=="function") return;
  const proto=Object.getPrototypeOf(pipeline);
  if (!proto || !Object.hasOwn(proto,"project") || pipeline.project!==proto.project ||
      pipeline.isCulled!==proto.isCulled || pipeline.pushRenderItem!==proto.pushRenderItem) return;
  const stock=pipeline.project;
  const stats:Profile={passes:0,candidates:0,updated:0,projected:0,culled:0,sorted:0,reused:0,
    passthrough:0,custom:0,errors:0};
  profiles.set(renderer,stats);
  let native:Project=raster.createProjection();
  let memo=new WeakMap<object,Item>();
  let nextSlot=0,capacity=128,used=0,dirty=0;
  let io=new Float64Array(HEADER+capacity*(OUTPUT+ROW));
  const live:Item[]=[];
  const methods=new WeakMap<object,boolean>();
  let previousMethod:any, previousWasStock=false;
  const wrapped=new WeakSet<object>();
  const sorted=new WeakSet<object>();
  let busy=false,disabled=false,mixed=false,ordered=false,collapseBatches=false,lastReport=-Infinity;
  let camera:any,list:any;

  function grow() {
    const n=Math.min(capacity*2,LIMIT);
    const next=new Float64Array(HEADER+n*(OUTPUT+ROW));
    next.set(io.subarray(0,HEADER+used));
    const start=HEADER+capacity*OUTPUT;
    next.set(io.subarray(start,start+dirty*ROW),HEADER+n*OUTPUT);
    capacity=n;
    io=next;
  }
  function item(object:any):Item {
    const slot=nextSlot++;
    const previous=new Float64Array(ROW);
    previous[0]=slot;
    previous[1]=-1;
    return {slot,previous,object,geometry:null,material:null,group:null,clip:null};
  }
  function enqueue(o:any,material:any,order:number,clip:any,group:any,part:number,
                   center:any,bound:any,radius:number,cull:boolean) {
    let ref=memo.get(o);
    if (!ref) {ref=item(o);memo.set(o,ref);}
    if (part>0) {
      const parts:Item[]=ref.parts??(ref.parts=[]);
      ref=parts[part]??(parts[part]=item(o));
    }
    ref.material=material;
    ref.geometry=o.geometry;
    ref.group=group;
    ref.clip=clip;
    if (used===capacity) grow();
    live[used]=ref;
    io[HEADER+used++]=ref.slot;
    const transparent=material.transparent===true || material.transmission>0 ||
      material.transmissionNode?.isNode || material.backdropNode?.isNode;
    const flags=(transparent?1:0)|(cull?2:0);
    const data=ref.previous;
    const sx=center?.x??0, sy=center?.y??0, sz=center?.z??0;
    const bx=bound?.x??0, by=bound?.y??0, bz=bound?.z??0;
    const wv=o.__trtWorldVer;
    if (wv!==undefined && ref.worldVer===wv &&
        data[1]===o.id && data[2]===flags && data[3]===order && data[4]===o.renderOrder &&
        data[5]===sx && data[6]===sy && data[7]===sz &&
        data[8]===bx && data[9]===by && data[10]===bz && data[11]===radius) return;
    const m=o.matrixWorld.elements;
    // matrixWorldNeedsUpdate has already been cleared before projection.
    // Exact element comparison also catches direct matrix writes. Constant
    // offsets save 16 loop iterations per mesh in non-JIT JavaScriptCore.
    if (data[1]===o.id && data[2]===flags && data[3]===order && data[4]===o.renderOrder &&
        data[5]===sx && data[6]===sy && data[7]===sz &&
        data[8]===bx && data[9]===by && data[10]===bz && data[11]===radius &&
        data[24]===m[12] && data[25]===m[13] && data[26]===m[14] && data[27]===m[15] &&
        data[12]===m[0] && data[13]===m[1] && data[14]===m[2] && data[15]===m[3] &&
        data[16]===m[4] && data[17]===m[5] && data[18]===m[6] && data[19]===m[7] &&
        data[20]===m[8] && data[21]===m[9] && data[22]===m[10] && data[23]===m[11]) {
      ref.worldVer=wv;
      return;
    }
    ref.worldVer=wv;
    data[1]=o.id; data[2]=flags; data[3]=order; data[4]=o.renderOrder;
    data[5]=sx; data[6]=sy; data[7]=sz;
    data[8]=bx; data[9]=by; data[10]=bz; data[11]=radius;
    for (let i=0;i<16;i++) data[12+i]=m[i];
    io.set(data,HEADER+capacity*OUTPUT+dirty++*ROW);
  }

  function object(o:any,order:number,clip:any) {
    let cull=!!o.frustumCulled;
    let center, bound, radius=0;
    if (o.occlusionTest) ordered=false;
    if (cull) {
      const method=o.intersectsFrustum;
      if (method!==previousMethod) {
        let stockMethod=method && methods.get(method);
        if (stockMethod===undefined && method) {
          stockMethod=builtInCulling(o);
          methods.set(method,stockMethod);
        }
        previousWasStock=!!stockMethod;
        previousMethod=method;
      }
      // Custom culling is user code. For a not-yet-bounded instance avoid
      // forcing a geometry sort sphere while it is outside the frustum.
      if (!previousWasStock || (o.boundingSphere!==undefined && o.geometry.boundingSphere===null && !o.isSprite)) {
        stats.custom++;
        if (pipeline.isCulled(o,camera)) return;
        cull=false;
      }
    }
    // A user intersection callback can replace both resources as part of
    // selecting detail. Read them after the callback just like r187.
    const geometry=o.geometry,material=o.material;
    if (o.isSprite) {
      const x=.5-o.center.x,y=.5-o.center.y;
      radius=.7071067811865476+Math.sqrt(x*x+y*y);
    } else {
      if (geometry.boundingSphere===null) geometry.computeBoundingSphere();
      center=geometry.boundingSphere.center;
      if (cull) {
        if (o.boundingSphere===null) o.computeBoundingSphere();
        const sphere=o.boundingSphere??geometry.boundingSphere;
        bound=sphere.center;radius=sphere.radius;
      }
    }
    if (Array.isArray(material)) {
      const groups=geometry.groups;
      for (let i=0;i<groups.length;i++) {
        const group=groups[i],mat=material[group.materialIndex];
        if (mat?.visible) enqueue(o,mat,order,clip,group,i,center,bound,radius,cull);
      }
    } else if (material.visible) enqueue(o,material,order,clip,null,0,center,bound,radius,cull);
  }

  function visit(o:any,order:number,clip:any) {
    if (o.visible===false) return;
    // Keep bundle construction and the unsupported-LineLoop diagnostic in
    // the original pipeline. Flush the prefix without sorting or replaying
    // any callbacks. The ordinary list sort then covers the whole pass.
    if (mixed || o.isLineLoop || (o.isBundleGroup && renderer.backend?.beginBundle!==undefined) ||
        nextSlot>=LIMIT || used>=LIMIT || (Array.isArray(o.material) && o.geometry?.groups &&
          (o.geometry.groups.length+nextSlot>LIMIT || o.geometry.groups.length+used>LIMIT))) {
      if (!mixed) {
        mixed=true;
        flush(false);
        stats.passthrough++;
      }
      return stock.call(pipeline,o,camera,order,list,clip);
    }
    if (o.layers.test(camera.layers)) {
      if (o.isGroup) {
        order=o.renderOrder;
        if (o.isClippingGroup && o.enabled) clip=clip.getGroupContext(o);
      } else if (o.isLOD) {
        if (o.autoUpdate===true) o.update(camera);
      } else if (o.isLight) {
        list.pushLight(o);
      } else if (o.isSprite || o.isMesh || o.isLine || o.isPoints) {
        if (collapseBatches) {
          const part=o.__trtPart;
          if (part?.batch?.collapsed) {
            if (part===part.batch.parts[0]) object(part.batch.mesh,order,clip);
            return;
          }
        }
        object(o,order,clip);
      }
    }
    const children=o.children;
    for (let i=0,n=children.length;i<n;i++) visit(children[i],order,clip);
  }

  function submit(ref:Item,z:number) {
    pipeline.pushRenderItem(list,ref.object,ref.geometry,ref.material,ref.previous[3],z,ref.group,ref.clip);
  }
  function recover() {
    // A rejected packet should not replay LOD callbacks, lights, custom
    // intersections or clipping group side effects. Finish just this prefix.
    disabled=true;
    stats.errors++;
    const p=pipeline._projScreenMatrix.elements;
    for (let i=0;i<used;i++) {
      const ref=live[i],a=ref.previous,m=ref.object.matrixWorld.elements;
      if ((a[2]&2) && pipeline.isCulled(ref.object,camera)) continue;
      const x=a[5],y=a[6],z=a[7];
      const dot=(k:number)=>m[k]*x+m[4+k]*y+m[8+k]*z+m[12+k];
      submit(ref,p[2]*dot(0)+p[6]*dot(1)+p[10]*dot(2)+p[14]*dot(3));
    }
  }

  function flush(sort:boolean) {
    if (!used) return;
    io[0]=used;io[1]=dirty;io[2]=(sort?1:0)|(camera.reversedDepth?2:0);io[3]=capacity;
    const m=pipeline._projScreenMatrix.elements;
    io[4]=m[2];io[5]=m[6];io[6]=m[10];io[7]=m[14];
    const planes=pipeline._frustum.planes;
    for (let i=0;i<6;i++) {
      const p=planes[i],k=8+i*4;
      io[k]=p.normal.x;io[k+1]=p.normal.y;io[k+2]=p.normal.z;io[k+3]=p.constant;
    }
    let count=-1;
    try {count=native(io);} catch { /* recover without resubmitting */ }
    if (!Number.isInteger(count) || count<0 || count>used) return recover();
    // r187 pools its RenderItems across frames. For the stock, sorted,
    // non-occlusion list, an unchanged opaque item only needs fresh depth
    // and an entry in this frame's visible list. Do not retain extra JS
    // references to culled objects or bypass callbacks on a custom list.
    const items=list.renderItems,opaque=list.opaque;
    const proto=Object.getPrototypeOf(list);
    const canReuse=sort && count>=64 && items?.length && opaque &&
      proto && Object.hasOwn(proto,"push") && list.push===proto.push &&
      Object.hasOwn(proto,"getNextRenderItem") && list.getNextRenderItem===proto.getNextRenderItem;
    let reused=0;
    for (let i=0,k=HEADER;i<count;i++,k+=OUTPUT) {
      const ref=live[io[k]],z=io[k+1],a=ref.previous;
      const row=canReuse && items[i];
      if (row && row.object===ref.object && !(a[2]&1) && row.geometry===ref.geometry &&
          row.material===ref.material && row.groupOrder===a[3] && row.renderOrder===a[4] &&
          row.group===ref.group && row.clippingContext===ref.clip) {
        row.z=camera.reversedDepth?-z:z;
        opaque.push(row);
        list.renderItemsIndex++;
        reused++;
      } else submit(ref,z);
    }
    stats.reused+=reused;
    stats.candidates+=used;stats.updated+=dirty;stats.projected+=count;stats.culled+=used-count;
    if (sort) {
      stats.sorted++;
      sorted.add(list);
    }
  }
  function deferSort(renderList:any) {
    if (wrapped.has(renderList)) return true;
    if (Object.hasOwn(renderList,"sort") || typeof renderList.sort!=="function") return false;
    const sort=renderList.sort;
    renderList.sort=function(opaque:any,transparent:any) {
      if (sorted.delete(this) && !opaque && !transparent) return;
      return sort.call(this,opaque,transparent);
    };
    wrapped.add(renderList);
    return true;
  }

  pipeline.project=function(scene:any,view:any,order:number,renderList:any,clip:any) {
    if (busy) return stock.call(this,scene,view,order,renderList,clip);
    busy=true;
    try {
      sorted.delete(renderList);
      if (disabled || view.isArrayCamera || this._bundleDepth || renderer.sortObjects!==true ||
          renderList.renderItemsIndex || this.isCulled!==proto.isCulled || this.pushRenderItem!==proto.pushRenderItem) {
        stats.passthrough++;
        return stock.call(this,scene,view,order,renderList,clip);
      }
      if (nextSlot>=LIMIT-capacity && nextSlot>LIMIT/2) {
        memo=new WeakMap();
        native=raster.createProjection();
        nextSlot=0;
      }
      stats.passes++;
      used=dirty=0;
      mixed=false;
      camera=view;
      list=renderList;
      ordered=!renderer._compilationPromises && !renderer._opaqueSort && !renderer._transparentSort && deferSort(list);
      collapseBatches=!scene.overrideMaterial && !renderer._compilationPromises &&
        renderer.__trtPrepareProject?.(scene,view,order,clip)===true;
      visit(scene,order,clip);
      if (!mixed) flush(ordered);
      if (boot?.report && performance.now()-lastReport>=4000) {
        lastReport=performance.now();
        boot.report({projection:{...stats,slots:nextSlot}});
      }
    } finally {
      collapseBatches=false;
      live.length=0;
      camera=list=null;
      busy=false;
    }
  };
}
