// Three r187 adapter for the native mobile forward program. Only standard,
// opaque static geometry is eligible. Custom node graphs, clipping, deformation,
// MRT and offscreen passes go through the regular TSL compiler in the same pass.
type Kernel=(op:number,...args:any[])=>number;
type Retained={id:number;index:any;p:any;n:any;pv:number;nv:number;iv:number;count:number};
const ROW=28,LIMIT=4096,SPAN=256;
const profiles=new WeakMap<object,Profile>();
type Profile={passes:number;frames:number;instances:number;draws:number;uploads:number;
  registered:number;rejected:number;bytes:number;refused:Record<string,number>};
export function forwardStats(r:object){
  const s=profiles.get(r);
  return s&&{...s,refused:{...s.refused}};
}

// Keep only weak references to editor objects. A 'dispose' event or GC
// during rendering cannot release a buffer referenced by the open encoder.
// Collect the ID here and retire it after backend.finishRender has submitted.
export function geometryCache(){
  let map=new WeakMap<object,Retained|null>();
  const live=new Map<number,WeakRef<any>>();
  const queue:number[]=[];
  const finalizer=typeof FinalizationRegistry==='function'&&typeof WeakRef==='function'?
    new FinalizationRegistry<number>(id=>{if(live.delete(id))queue.push(id);}):null;
  function remove(g:any){
    const entry=map.get(g);
    if(!entry)return;
    g.removeEventListener('dispose',onDispose);
    finalizer?.unregister(g);
    map.delete(g);
    live.delete(entry.id);
    queue.push(entry.id);
  }
  function onDispose(e:any){remove(e.target);}
  return {
    get:(g:any)=>map.get(g),
    set(g:any,item:Retained|null){
      remove(g);
      map.set(g,item);
      if(!item)return;
      if(typeof WeakRef==='function')live.set(item.id,new WeakRef(g));
      finalizer?.register(g,item.id,g);
      g.addEventListener('dispose',onDispose);
    },
    collect(kernel:Kernel){
      for(const id of queue)kernel(5,id);
      queue.length=0;
    },
    clear(){
      // All registered IDs are freed by a single native dispose.
      for(const ref of live.values()){
        const g=ref.deref();
        if(!g)continue;
        g.removeEventListener('dispose',onDispose);
        finalizer?.unregister(g);
      }
      live.clear();
      map=new WeakMap();
      queue.length=0;
    },
  };
}

function attribute(a:any){
  return a?.itemSize===3 && a.array instanceof Float32Array && !a.normalized &&
    !a.isInterleavedBufferAttribute && !a.isInstancedBufferAttribute && a.usage===35044;
}
function compatible(m:any,o:any,g:any,clip:any){
  return o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh && !o.isBatchedMesh &&
    !o.occlusionTest && !o.morphTargetInfluences?.length && !o.customDepthMaterial &&
    !g.indirect && !g.isInstancedBufferGeometry && !g.__threeRTBatch &&
    !m.isNodeMaterial && !m.isShaderMaterial &&
    (m.isMeshStandardMaterial||m.isMeshBasicMaterial||m.isMeshLambertMaterial) &&
    m.visible && !m.transparent && m.opacity===1 && !m.alphaTest && !m.alphaHash &&
    !m.transmission && m.side===0 && m.blending===1 && m.depthTest && m.depthWrite &&
    m.depthFunc===3 && m.colorWrite && !m.wireframe && !m.stencilWrite && !m.polygonOffset &&
    !m.flatShading && !m.vertexColors && !m.displacementMap && !m.envMap &&
    !m.alphaMap && !m.map && !m.emissiveMap && !m.normalMap && !m.aoMap && !m.lightMap &&
    !m.metalnessMap && !m.roughnessMap && !m.bumpMap && !m.clippingPlanes?.length &&
    !m.sheen && !m.iridescence && !m.anisotropy && !m.clearcoat &&
    !Object.hasOwn(m,'onBeforeCompile') && !Object.hasOwn(m,'onBeforeRender') &&
    !clip?.unionPlanes?.length && !clip?.intersectionPlanes?.length;
}

function lightSet(lights:any,shadows:boolean){
  let sun:any,fill:any,hemi:any,ambient:any;
  for(const l of lights.getLights()){
    if(l.isDirectionalLight){
      if(l.colorNode||l.targetNode||fill)return;
      if(!sun)sun=l;
      else if(shadows&&l.castShadow){
        if(sun.castShadow)return;
        fill=sun;sun=l;
      }else fill=l;
    }else if(l.isHemisphereLight&&!hemi)hemi=l;
    else if(l.isAmbientLight&&!ambient)ambient=l;
    else return;
  }
  return {sun,fill,hemi,ambient,shadow:shadows&&sun?.castShadow?sun.shadow:null};
}
function viewData(frame:Float32Array,renderer:any,scene:any,camera:any,lights:any){
  const {sun,fill,hemi,ambient,shadow}=lights;
  frame.fill(0);
  const v=camera.matrixWorldInverse;
  const matrix=camera.projectionMatrix.clone().multiply(v);
  matrix.toArray(frame,0);
  if(shadow){
    if(!shadow.matrix || shadow.camera?.isOrthographicCamera!==true || shadow.filterNode)return false;
    shadow.matrix.toArray(frame,16);
    frame[72]=shadow.normalBias;frame[73]=shadow.bias;frame[74]=shadow.intensity??1;
  }
  for(let i=0;i<4;i++)frame[32+i]=-v.elements[4*i+2];
  const axis=(i:number,l:any)=>{
    if(!l){frame[i+1]=1;return true;}
    const p=l.matrixWorld.elements,t=l.target?.matrixWorld.elements;
    const x=p[12]-(t?.[12]??0),y=p[13]-(t?.[13]??0),z=p[14]-(t?.[14]??0);
    const mag=Math.hypot(x,y,z);
    if(!mag)return false;
    frame[i]=x/mag;frame[i+1]=y/mag;frame[i+2]=z/mag;
    return true;
  };
  const light=(i:number,l:any,c=l?.color)=>{
    if(!l)return;
    frame[i]+=l.intensity*c.r;frame[i+1]+=l.intensity*c.g;frame[i+2]+=l.intensity*c.b;
  };
  if(!axis(36,hemi)||!axis(48,sun)||!axis(56,fill))return false;
  light(40,hemi);light(40,ambient);
  light(44,hemi,hemi?.groundColor);light(44,ambient);
  light(52,sun);light(60,fill);
  const fog=scene.fog;
  if(fog){
    fog.color.toArray(frame,64);
    if(fog.isFog && fog.far>fog.near){frame[67]=-1;frame[68]=fog.near;frame[69]=fog.far;}
    else if(fog.isFogExp2)frame[67]=fog.density;
    else return false;
  }
  frame[70]=renderer.toneMappingExposure;
  frame[71]=renderer.toneMapping;
  const e=camera.matrixWorld.elements;
  frame[76]=e[12];frame[77]=e[13];frame[78]=e[14];
  return true;
}

export function installForward(renderer:any,boot:any){
  if(boot?.preset!=='rapid'||boot.tune==='bridge'||boot.tune==='stock'||profiles.has(renderer))return;
  const host=globalThis as any;
  const create=host.__native?.raster?.createForward;
  const backend=renderer.backend;
  if(!create||!backend?.isWebGPUBackend||!renderer._renderObjectDirect||!backend.finishRender)return;
  const stats:Profile={passes:0,frames:0,instances:0,draws:0,uploads:0,registered:0,
    rejected:0,bytes:0,refused:Object.create(null)};
  profiles.set(renderer,stats);
  const kernel:Kernel=create(),frame=new Float32Array(80);
  const data=new Float32Array(ROW*SPAN),words=new Uint32Array(data.buffer);
  const meshes=geometryCache();
  let pending=0,total=0;
  let last=-Infinity;
  let pass:any,context:any,current:any,scene:any,camera:any,lights:any,rawLights:any;
  let bgra=false,disabled=false,ready=false,seeded=false;
  const probe={geometry:null,material:null,object:null,group:null};
  function reject(why:string){
    if(boot.report)stats.refused[why]=(stats.refused[why]??0)+1;
    return false;
  }
  function geometry(o:any,m:any,g:any){
    const p=g.attributes.position,n=g.attributes.normal;
    if(!attribute(p)||!attribute(n)||n.count!==p.count||
       g.drawRange.start!==0||g.drawRange.count<(g.index?.count??p.count))return;
    probe.geometry=g;probe.material=m;probe.object=o;
    const index=renderer._geometries.getIndex(probe);
    let ref=meshes.get(g);
    if(ref===null)return;
    if(ref){
      if(ref.p===p && ref.n===n && ref.index===index && ref.pv===p.version &&
          ref.nv===n.version && ref.iv===(index?.version??0))return ref;
      // A mesh edited after registration remains on the dynamic TSL path.
      meshes.set(g,null);
      return;
    }
    if(index&&(index.itemSize!==1||index.usage!==35044||index.isInterleavedBufferAttribute))return;
    const id=kernel(1,p.array,n.array,index?.array??null);
    if(!id){stats.rejected++;meshes.set(g,null);return;}
    ref={id,p,n,index,pv:p.version,nv:n.version,iv:index?.version??0,count:index?.count??p.count};
    meshes.set(g,ref);
    stats.registered++;
    return ref;
  }
  function flush(){
    if(!pending)return;
    const length=kernel(3,data,pending);
    if(!length||length%12)throw Error('Invalid native ThreeRT draw list');
    pass._raster(words,length);
    stats.draws+=length/12;
    stats.instances+=pending;
    pending=0;
    const sets=current.currentSets;
    if(sets.pipeline!==null){
      sets.pipeline=null;sets.attributes={};sets.index=null;sets.bindingGroups=[];
    }
  }
  function setup(ctx:any,s:any,c:any,l:any){
    current=backend.get(ctx);
    pass=current.currentPass;
    context=ctx;scene=s;camera=c;rawLights=l;
    ready=seeded=false;
    total=0;
    stats.passes++;
    if(!pass?._raster||!s.isScene||s.overrideMaterial||s.environment||s.environmentNode||s.fogNode||
       ctx.sampleCount!==1||ctx.stencil||ctx.occlusionQueryCount||c.isArrayCamera||
       renderer.logarithmicDepthBuffer||renderer.reversedDepthBuffer||renderer.outputColorSpace!=='srgb'||
       ![0,1,2,4].includes(renderer.toneMapping)||!l?.getLights||
       backend.utils.getCurrentDepthStencilFormat(ctx)!=='depth24plus')return false;
    const format=backend.utils.getCurrentColorFormat(ctx);
    if(format!=='rgba8unorm'&&format!=='bgra8unorm')return false;
    bgra=format==='bgra8unorm';
    lights=lightSet(l,renderer.shadowMap.enabled);
    return !!lights;
  }
  function begin(){
    if(!viewData(frame,renderer,scene,camera,lights))return false;
    let shadow=0;
    if(lights.shadow){
      const depth=lights.shadow.map?.depthTexture;
      if(!depth)return false;
      shadow=backend.get(depth).texture?._id;
      if(!shadow)return false;
    }
    ready=kernel(2,frame,bgra?1:0,shadow)===1;
    if(ready)stats.frames++;
    return ready;
  }
  function append(o:any,m:any,s:any,c:any,l:any,group:any,clip:any,id:any){
    const ctx=renderer._currentRenderContext;
    if(!ctx||ctx.textures!==null||ctx.renderTarget||renderer._currentRenderBundle||group||id!=null)return false;
    if(!context)disabled=!setup(ctx,s,c,l);
    if(disabled||ctx!==context||s!==scene||camera!==c||l!==rawLights||current.currentPass!==pass||
        total>=LIMIT)return reject('pass');
    // Let the first real TSL receiver update Three's shadow map. It renders
    // its own nested passes before the first native forward packet.
    if(lights.shadow && !seeded){
      if(o.receiveShadow&&m.isMeshStandardMaterial)seeded=true;
      return reject('shadow');
    }
    const g=o.geometry;
    if(!g||!compatible(m,o,g,clip)||scene.fog&&!m.fog||
       renderer.toneMapping&&!m.toneMapped||scene.overrideMaterial||
       Object.hasOwn(o,'onBeforeRender')||Object.hasOwn(o,'onAfterRender'))return reject('material');
    const world=o.matrixWorld;
    if(!(world.determinant()>1e-16))return reject('mirrored');
    if(!ready&&!begin()){disabled=true;return reject('setup');}
    const ref=geometry(o,m,g);
    if(!ref)return reject('geometry');
    if(pending===SPAN)flush();
    const i=(pending++)*ROW;
    total++;
    data[i]=ref.id;data[i+1]=0;
    world.toArray(data,i+2);
    m.color.toArray(data,i+18);data[i+21]=m.isMeshBasicMaterial?0:1;
    const glow=m.emissive;
    data[i+22]=glow?glow.r*m.emissiveIntensity:0;
    data[i+23]=glow?glow.g*m.emissiveIntensity:0;
    data[i+24]=glow?glow.b*m.emissiveIntensity:0;
    data[i+25]=o.receiveShadow?1:0;
    data[i+26]=m.roughness??1;
    data[i+27]=m.metalness??0;
    renderer.info.update(o,ref.count,1);
    return true;
  }
  const direct=renderer._renderObjectDirect;
  renderer._renderObjectDirect=function(o:any,m:any,s:any,c:any,l:any,g:any,clip:any,id:any){
    if(append(o,m,s,c,l,g,clip,id))return;
    flush();
    return direct.call(this,o,m,s,c,l,g,clip,id);
  };
  const finish=backend.finishRender;
  backend.finishRender=function(ctx:any){
    if(context!==ctx)return finish.call(this,ctx);
    if(ready){
      flush();
      const written=kernel(4);
      if(!written)throw Error('ThreeRT instance upload failed');
      stats.uploads+=Number(written>1);
      stats.bytes+=written-1;
    }
    context=pass=current=scene=camera=lights=rawLights=null;
    probe.geometry=probe.material=probe.object=null;
    ready=false;
    const result=finish.call(this,ctx);
    meshes.collect(kernel);
    if(boot.report && performance.now()-last>3500){
      last=performance.now();
      boot.report({forward:stats});
    }
    return result;
  };
  const stop=renderer.dispose;
  renderer.dispose=function(){
    const result=stop.call(this);
    if(!context){
      meshes.clear();
      kernel(6);
    }
    return result;
  };
}
