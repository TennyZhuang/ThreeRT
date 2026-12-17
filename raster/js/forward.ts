import {unlitColor} from './unlit.ts';

// Three r187 adapter for the native mobile forward program. The optional
// reduced display tier also accepts vertex colors and uniform-only RGB
// expressions. General TSL, clipping, deformation and offscreen passes
// use the renderer's usual pipeline.
type Kernel=(op:number,...args:any[])=>number;
type Retained={id:number;index:any;p:any;n:any;c:any;pv:number;nv:number;cv:number;iv:number;count:number};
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
function colorAttribute(a:any){
  return (a?.itemSize===3||a?.itemSize===4) && a.array instanceof Float32Array && !a.normalized &&
    !a.isInterleavedBufferAttribute && !a.isInstancedBufferAttribute && a.usage===35044;
}
// An optional reduced-lighting tier can consume unmodified RGB attributes
// directly. Never attempt to interpret a general expression, texture or a
// custom vertex transform in the native program.
export function attributeColor(m:any,g:any){
  return !!(m?.isMeshStandardNodeMaterial&&!m.isMeshPhysicalNodeMaterial&&
    g?.attributes?.position?.count<24000&&colorAttribute(g.attributes.color)&&
    m.colorNode?.type==='AttributeNode'&&m.colorNode.getAttributeName?.()==='color'&&
    !m.vertexNode&&!m.positionNode&&!m.normalNode&&!m.emissiveNode&&!m.alphaTestNode&&
    !m.opacityNode&&!m.lightsNode&&!m.fragmentNode&&!m.outputNode&&!m.depthNode&&
    !m.maskNode&&!m.contextNode&&!m.envNode&&!m.backdropNode&&
    (!m.envMap||m.envMap.isCubeTexture&&m.envMap.isRenderTargetTexture)&&
    !m.transmissionNode&&!m.shadowNode&&!m.castShadowNode&&!m.receivedShadowNode);
}
function compatible(m:any,o:any,g:any,clip:any,rgb=false){
  const instanced=o.isInstancedMesh;
  if(instanced && (o.instanceColor || o.morphTexture || !(o.count>=1 && o.count<=256) ||
     !(o.instanceMatrix?.array instanceof Float32Array) || o.instanceMatrix.array.length<o.count*16))return false;
  if(m.vertexColors && !colorAttribute(g.attributes?.color))return false;
  return o.isMesh && !o.isSkinnedMesh && !o.isBatchedMesh &&
    !o.occlusionTest && !o.morphTargetInfluences?.length && !o.customDepthMaterial &&
    !g.indirect && !g.isInstancedBufferGeometry && !g.__threeRTBatch &&
    (rgb||!m.isNodeMaterial) && !m.isShaderMaterial &&
    (rgb||m.isMeshStandardMaterial||m.isMeshBasicMaterial||m.isMeshLambertMaterial||m.isMeshPhongMaterial) &&
    m.visible && !m.transparent && m.opacity===1 && !m.alphaTest && !m.alphaHash &&
    !m.transmission && (m.side===0||m.side===2) && m.blending===1 && m.depthTest && m.depthWrite &&
    m.depthFunc===3 && m.colorWrite && !m.wireframe && !m.stencilWrite && !m.polygonOffset &&
    !m.flatShading && !m.displacementMap && (rgb||!m.envMap) &&
    !m.alphaMap && !m.map && !m.emissiveMap && !m.normalMap && !m.aoMap && !m.lightMap &&
    !m.metalnessMap && !m.roughnessMap && !m.bumpMap && !m.clippingPlanes?.length &&
    !m.sheen && !m.iridescence && !m.anisotropy && !m.clearcoat &&
    !Object.hasOwn(m,'onBeforeCompile') && !Object.hasOwn(m,'onBeforeRender') &&
    !clip?.unionPlanes?.length && !clip?.intersectionPlanes?.length;
}

function lightSet(lights:any,shadows:boolean,simple=false){
  let sun:any,fill:any,hemi:any,ambient:any;
  for(const l of lights.getLights()){
    if(l.isDirectionalLight||simple&&l.isSunLight){
      if(l.colorNode||l.targetNode||fill)return;
      if(!sun)sun=l;
      else if(shadows&&l.castShadow){
        if(sun.castShadow)return;
        fill=sun;sun=l;
      }else fill=l;
    }else if(l.isHemisphereLight&&!hemi)hemi=l;
    else if(l.isAmbientLight&&!ambient)ambient=l;
    // The opt-in vertex-color program uses ambient and directional light.
    // Unshadowed auxiliary emitters need no per-addon registration. Leave
    // shadow casters and node-controlled lighting on the full TSL path.
    else if(simple&&l.isLight&&!l.castShadow&&!l.colorNode&&!l.targetNode&&
            !l.isAmbientLight&&!l.isHemisphereLight&&!l.isRectAreaLight&&!l.isLightProbe)continue;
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
  const budget=boot.attributeBudget;
  const unlit=new Float32Array(3);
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
  function geometry(o:any,m:any,g:any,rgb:boolean){
    const p=g.attributes.position,n=g.attributes.normal,c=rgb||m.vertexColors?g.attributes.color:null;
    if(!attribute(p)||!attribute(n)||n.count!==p.count||(c&&(!colorAttribute(c)||c.count!==p.count))||
       g.drawRange.start!==0||g.drawRange.count<(g.index?.count??p.count))return;
    probe.geometry=g;probe.material=m;probe.object=o;
    const index=renderer._geometries.getIndex(probe);
    let ref=meshes.get(g);
    if(ref===null)return;
    if(ref){
      if(ref.p===p && ref.n===n && ref.c===c && ref.index===index && ref.pv===p.version &&
          ref.nv===n.version && ref.cv===(c?.version??0) && ref.iv===(index?.version??0))return ref;
      // A mesh edited after registration remains on the dynamic TSL path.
      meshes.set(g,null);
      return;
    }
    if(index&&(index.itemSize!==1||index.usage!==35044||index.isInterleavedBufferAttribute))return;
    const id=c?kernel(1,p.array,n.array,index?.array??null,c.array,c.itemSize):kernel(1,p.array,n.array,index?.array??null);
    if(!id){stats.rejected++;meshes.set(g,null);return;}
    ref={id,p,n,c,index,pv:p.version,nv:n.version,cv:c?.version??0,iv:index?.version??0,count:index?.count??p.count};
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
    if(!pass?._raster||!s.isScene||s.overrideMaterial||s.environment||s.environmentNode||s.fogNode&&!budget||
       ctx.sampleCount!==1||ctx.stencil||ctx.occlusionQueryCount||c.isArrayCamera||
       renderer.logarithmicDepthBuffer||renderer.reversedDepthBuffer||renderer.outputColorSpace!=='srgb'||
       ![0,1,2,4].includes(renderer.toneMapping)||!l?.getLights||
       backend.utils.getCurrentDepthStencilFormat(ctx)!=='depth24plus')return false;
    const format=backend.utils.getCurrentColorFormat(ctx);
    if(format!=='rgba8unorm'&&format!=='bgra8unorm')return false;
    bgra=format==='bgra8unorm';
    lights=lightSet(l,renderer.shadowMap.enabled,!!budget);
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
  const tempMat=new Float32Array(16);
  function mulAffine(a:ArrayLike<number>,b:Float32Array,off:number,out:Float32Array){
    const a0=a[0],a1=a[1],a2=a[2],a4=a[4],a5=a[5],a6=a[6],a8=a[8],a9=a[9],a10=a[10],a12=a[12],a13=a[13],a14=a[14];
    const b0=b[off],b1=b[off+1],b2=b[off+2],b4=b[off+4],b5=b[off+5],b6=b[off+6],b8=b[off+8],b9=b[off+9],b10=b[off+10],b12=b[off+12],b13=b[off+13],b14=b[off+14];
    if(b[off+3]!==0||b[off+7]!==0||b[off+11]!==0||b[off+15]!==1)return false;
    out[0]=a0*b0+a4*b1+a8*b2; out[1]=a1*b0+a5*b1+a9*b2; out[2]=a2*b0+a6*b1+a10*b2; out[3]=0;
    out[4]=a0*b4+a4*b5+a8*b6; out[5]=a1*b4+a5*b5+a9*b6; out[6]=a2*b4+a6*b5+a10*b6; out[7]=0;
    out[8]=a0*b8+a4*b9+a8*b10; out[9]=a1*b8+a5*b9+a9*b10; out[10]=a2*b8+a6*b9+a10*b10; out[11]=0;
    out[12]=a0*b12+a4*b13+a8*b14+a12; out[13]=a1*b12+a5*b13+a9*b14+a13; out[14]=a2*b12+a6*b13+a10*b14+a14; out[15]=1;
    const det=out[0]*(out[5]*out[10]-out[6]*out[9])-out[4]*(out[1]*out[10]-out[2]*out[9])+out[8]*(out[1]*out[6]-out[2]*out[5]);
    return det>1e-16;
  }
  function append(o:any,m:any,s:any,c:any,l:any,group:any,clip:any,id:any){
    const ctx=renderer._currentRenderContext;
    if(!ctx||ctx.textures!==null||ctx.renderTarget||renderer._currentRenderBundle||group||id!=null)return false;
    if(budget&&!budget(s,c))return false;
    const rgb=!!budget&&attributeColor(m,o.geometry);
    const plain=!!budget&&!rgb&&unlitColor(m,o.geometry,unlit);
    if(budget&&!rgb&&!plain)return false;
    if(!context)disabled=!setup(ctx,s,c,l);
    const count=o.isInstancedMesh?o.count:1;
    if(disabled||ctx!==context||s!==scene||camera!==c||l!==rawLights||current.currentPass!==pass||
        total+count>LIMIT)return reject('pass');
    // Let the first real TSL receiver update Three's shadow map only when the
    // shadow map actually needs to render this frame.
    if(lights.shadow && !seeded){
      if(!lights.shadow.autoUpdate && !lights.shadow.needsUpdate && lights.shadow.map?.depthTexture){
        seeded=true;
      }else{
        if(o.receiveShadow&&(m.isMeshStandardMaterial||m.isMeshLambertMaterial||m.isMeshPhongMaterial))seeded=true;
        return reject('shadow');
      }
    }
    const g=o.geometry;
    if(!g||!compatible(m,o,g,clip,rgb||plain)||scene.fog&&!m.fog||
       renderer.toneMapping&&!m.toneMapped||scene.overrideMaterial||
       Object.hasOwn(o,'onBeforeRender')||Object.hasOwn(o,'onAfterRender'))return reject('material');
    const world=o.matrixWorld;
    if(!(world.determinant()>1e-16))return reject('mirrored');
    if(o.isInstancedMesh){
      const arr=o.instanceMatrix.array,we=world.elements;
      for(let k=0;k<count;k++)if(!mulAffine(we,arr,k*16,tempMat))return reject('mirrored');
    }
    if(!ready&&!begin()){disabled=true;return reject('setup');}
    const ref=geometry(o,m,g,rgb);
    if(!ref)return reject('geometry');
    const doubleSide=m.side===2?1:0;
    const lit=plain||m.isMeshBasicMaterial?0:(doubleSide?2:1);
    const glow=m.emissive,gi=m.emissiveIntensity??1;
    const gr=glow?glow.r*gi:0,gg=glow?glow.g*gi:0,gb=glow?glow.b*gi:0;
    const recv=o.receiveShadow?1:0;
    const rough=m.isMeshPhongMaterial?Math.min(.95,Math.max(.12,1-Math.sqrt((m.shininess??30)/100))):m.isMeshLambertMaterial?1:(m.roughness??1);
    const metal=m.metalness??0;
    const cr=rgb?1:plain?unlit[0]:m.color.r;
    const cg=rgb?1:plain?unlit[1]:m.color.g;
    const cb=rgb?1:plain?unlit[2]:m.color.b;
    if(o.isInstancedMesh){
      const arr=o.instanceMatrix.array,we=world.elements;
      for(let k=0;k<count;k++){
        if(pending===SPAN)flush();
        const i=(pending++)*ROW;
        total++;
        mulAffine(we,arr,k*16,tempMat);
        data[i]=ref.id;data[i+1]=doubleSide;
        data.set(tempMat,i+2);
        data[i+18]=cr;data[i+19]=cg;data[i+20]=cb;data[i+21]=lit;
        data[i+22]=gr;data[i+23]=gg;data[i+24]=gb;data[i+25]=recv;
        data[i+26]=rough;data[i+27]=metal;
      }
      renderer.info.update(o,ref.count,count);
      return true;
    }
    if(pending===SPAN)flush();
    const i=(pending++)*ROW;
    total++;
    data[i]=ref.id;data[i+1]=doubleSide;
    world.toArray(data,i+2);
    data[i+18]=cr;data[i+19]=cg;data[i+20]=cb;data[i+21]=lit;
    data[i+22]=gr;data[i+23]=gg;data[i+24]=gb;data[i+25]=recv;
    data[i+26]=rough;data[i+27]=metal;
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
