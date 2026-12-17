import { BufferAttribute } from 'three/src/core/BufferAttribute.js';

// r187 can flatten a whole city into a few draws. Cull in small,
// stable blocks instead of throwing away the entire mesh.
// This stream is local to one view and never installed on BufferGeometry.
export function clusterIndices(renderer:any) {
  const create=(globalThis as any).__native?.raster?.createClusters;
  const manager=renderer._geometries;
  if(!create||!manager?.getIndex||!manager.updateAttribute)return;
  const views=new WeakMap<object,any>();
  const original=manager.getIndex;
  const packet=new Float32Array(16);
  let projection:any,camera:any,epoch=0;
  manager.getIndex=function(ro:any){
    if(camera&&ro.camera===camera&&!ro.group&&!ro.material.wireframe){
      const v=views.get(ro.object);
      if(v?.epoch===epoch&&v.geometry===ro.geometry&&v.material===ro.material)return v.index;
    }
    return original.call(this,ro);
  };
  function build(o:any,g:any,p:any,m:any){
    const source=g.index;
    const select=source?create(p.array,source.array):create(p.array);
    if(!select)return;
    const index=new BufferAttribute(new Uint32Array(source?.count??p.count),1);
    const state={geometry:g,material:m,position:p,version:p.version,select,index,source,
      indexVersion:source?.version,epoch:-1};
    views.set(o,state);
    const release=()=>{
      views.delete(o);
      manager.attributes.delete(index);
      g.removeEventListener('dispose',release);
    };
    g.addEventListener('dispose',release);
    return state;
  }
  return {
    begin(view:any){
      epoch++;
      camera=view;
      projection??=view.projectionMatrix.clone();
    },
    end(){camera=null;},
    visible(o:any,g:any,m:any){
      let v=views.get(o);
      if(v)v.epoch=-1;
      const p=g.attributes.position,source=g.index,size=source?.count??p?.count;
      if(!camera||!o.frustumCulled||g.__threeRTBatch||m.transparent||m.positionNode||g.groups?.length||
          !p||p.itemSize!==3||p.isInterleavedBufferAttribute||p.normalized||p.usage!==35044||
          size<(source?2400:24000)||size>1500000||p.array?.length!==p.count*3||
          !(p.array instanceof Float32Array)||g.drawRange.start!==0||g.drawRange.count<size)return true;
      if(source&&(source.itemSize!==1||source.usage!==35044||source.normalized||
          !(source.array instanceof Uint16Array||source.array instanceof Uint32Array)||
          source.count!==source.array.length))return true;
      // A previous manager may already have picked a reduced stream.
      // Its topology and error bound take priority over a spatial filter
      // built on the publisher's original index buffer.
      if(original.call(manager,{object:o,material:m,geometry:g,camera,group:null})!==source)return true;
      if(!v)v=build(o,g,p,m);
      if(!v||v.position!==p||p.version!==v.version||v.geometry!==g||v.material!==m||
         v.source!==source||source?.version!==v.indexVersion)return true;
      projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(o.matrixWorld);
      projection.toArray(packet);
      const nearest=m.depthTest&&m.depthWrite&&m.depthFunc===3&&!m.alphaTest&&!m.alphaTestNode&&
        !m.depthNode&&!m.fragmentNode&&!m.polygonOffset&&!m.alphaToCoverage&&!m.stencilWrite;
      const count=v.select(packet,v.index.array,nearest?1:0);
      if(count<0||count>size)return true;
      if(!count)return false;
      v.index.count=count;
      v.index.clearUpdateRanges();
      v.index.addUpdateRange(0,count);
      v.index.needsUpdate=true;
      manager.updateAttribute(v.index,2);
      v.epoch=epoch;
      return true;
    }
  };
}
