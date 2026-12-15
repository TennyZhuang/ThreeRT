// Rapid preset for the pinned Derby revision. Only affect the r187 renderer's
// draw list and shader construction. The original materials, transforms,
// geometry, damage attributes and picking/collision objects stay live.
import {planarRoughness} from "./lighting.ts";

type Stats={
  maps:number; floors:number; surfaces:number; shadowLists:number;
  shadowsSkipped:number; opaqueDepth:number; litVariants:number; trimGroups:number; trimSkipped:number;
  instances:number; culled:number; instanceWrites:number; sky:number; particles:number; vertexIBL:number; tone:number;
};
const profiles=new WeakMap<object,Stats>();
export function derbyStats(renderer:object) {
  const profile=profiles.get(renderer);
  return profile && {...profile};
}

// Approximate the combined ACES filmic and sRGB transfer for this preset.
// Coefficients fit the neutral axis on a logarithmic exposure grid. The
// per-channel fit loses some hue correction on saturated colors, but avoids
// two matrices, pow and a branch in each display fragment. Leave linear
// buffers and other tone curves alone. Use the guest's own TSL graph.
export function mobileTone(output:any,exposure:any,opaque:boolean) {
  const raw=output?.colorNode;
  if (!output?.isRenderOutputNode || output.getToneMapping?.()!==4 || output.outputColorSpace!=="srgb" ||
      !raw?.rgb?.toVec4 || !exposure) return output;
  const alpha=opaque?null:raw.a.clamp();
  const associated=alpha && output.premultipliedAlpha;
  const rgb=associated?raw.rgb.div(alpha.max(.0001)):raw.rgb;
  const x=rgb.mul(exposure).clamp(0,16);
  const y=x.mul(x.mul(1.0107053).add(.3212252)).sub(.0006412)
    .div(x.mul(x.add(.4328066)).add(.0689831)).clamp();
  return (associated?y.mul(alpha):y).toVec4(alpha??raw.a);
}

function solid(m:any) {
  return (m?.isMeshStandardNodeMaterial || m?.isMeshStandardMaterial) && !m.isMeshPhysicalNodeMaterial &&
    m.visible && m.depthTest && m.depthWrite && m.opacity===1 && !m.transparent &&
    !m.alphaTest && !m.alphaTestNode && !m.alphaMap && !m.alphaHash && !m.opacityNode && !m.transmission &&
    !m.transmissionNode && !m.positionNode && !m.depthNode && !m.displacementMap &&
    !m.maskNode && !m.maskShadowNode && !m.castShadowNode && !m.castShadowPositionNode &&
    !m.envNode && !m.envMap && !m.fragmentNode && !m.lightsNode && !m.wireframe;
}

// The arena is a horizontal disc. Verify the UV basis rather than assuming
// a particular geometry name or hardcoding the radius. With U along +X, V
// along -Z and N along +Y, tangent normals (x,y,z) become (x,z,-y). Keep
// the texture and its live coordinates, removing the per-pixel cross products
// and screen derivatives. Use the title's own TSL constructors throughout.
function arenaNormal(o:any,g:any,m:any) {
  const normal=m.normalNode;
  const tex=normal?.node;
  const scale=normal?.scaleNode?.value;
  if (normal?.type!=="NormalMapNode" || normal.normalMapType!==0 || normal.unpackNormalMode ||
      !tex?.isTextureNode || !tex.xzy?.mul || !normal.scaleNode?.isConstNode || scale?.x!==1 || scale?.y!==1 ||
      o.isInstancedMesh || o.isSkinnedMesh || m.side!==0 || !o.receiveShadow || o.castShadow) return;
  const {position:p,normal:n,uv}=g.attributes;
  if (!p || !n || !uv || p.count<3 || p.count>256 || n.count!==p.count || uv.count!==p.count) return;
  const radius=g.boundingSphere?.radius;
  if (!(radius>100) || !Number.isFinite(radius)) return;
  for (let i=0;i<p.count;i++) {
    if (Math.abs(n.getX(i))+Math.abs(n.getZ(i))+Math.abs(1-n.getY(i))>1e-5 ||
        Math.abs(p.getX(i)/(2*radius)+.5-uv.getX(i))>1e-5 ||
        Math.abs(-p.getZ(i)/(2*radius)+.5-uv.getY(i))>1e-5) return;
  }
  const sample=tex.xzy.mul(o.position.clone().set(1,1,-1)).add(o.position.clone().set(0,0,1));
  const node=new normal.constructor(sample,null);
  node.normalMapType=1; // ObjectSpaceNormalMap
  return node;
}

type Surface={vehicle:boolean; floor?:any; source?:any};
function sky(o:any,m:any) {
  return o.isSkyMesh && m?.isNodeMaterial && m.vertexNode && m.colorNode &&
    m.depthTest && !m.depthWrite && m.depthFunc===3 && m.side===1 && !m.transparent;
}

function sharedParticleSample(m:any) {
  const color=m.colorNode,alpha=m.opacityNode,texture=color?.node;
  const channel=alpha?.aNode?.aNode,second=channel?.node;
  return m.isMeshBasicNodeMaterial && m.transparent && !m.depthWrite &&
    texture?.isTextureNode && color.components==="xyz" && channel?.components==="w" &&
    alpha.op==="*" && alpha.aNode.op==="*" && second?.isTextureNode &&
    second.value===texture.value && texture.uvNode?.getAttributeName?.()==="uv" &&
    second.uvNode?.getAttributeName?.()==="uv" && !texture.levelNode && !second.levelNode;
}

// The level already captures the live sky in a cube for its lighting. Reuse
// that cube in the display pass while preserving the original shader for
// capture. An offset in local space accounts for camera motion in the box.
function skyView(node:any,Attribute:any,Uniform:any,stats:Stats) {
  const local=Object.create(node);
  local.setup=function(builder:any) {
    const env=builder.environmentNode,object=builder.object;
    const w=object.matrixWorld.elements;
    if (!builder.renderer.getRenderTarget() && env?.isCubeTextureNode && env.value?.isRenderTargetTexture &&
        w[0]===w[5] && w[5]===w[10] && w[0]>0 && !w[1] && !w[2] && !w[4] && !w[6] && !w[8] && !w[9]) {
      const offset=new Uniform(object.position.clone());
      offset.onRenderUpdate((frame:any)=>{
        const c=frame.camera.matrixWorld.elements,t=object.matrixWorld.elements;
        return offset.value.set((c[12]-t[12])/t[0],(c[13]-t[13])/t[5],(c[14]-t[14])/t[10]);
      });
      this.colorNode=env.sample(new Attribute("position","vec3").sub(offset)).level(0).rgb;
      stats.sky++;
    }
    return node.setup.call(this,builder);
  };
  return local;
}

// Only diffuse environment lighting varies slowly over this flat disc.
// Interpolate it from the vertices. Reflections, shadowing and normal detail
// continue to be evaluated at pixel frequency, including the moving sun.
function arenaView(node:any,local:any,stats:Stats) {
  // Only the known rapid Phong variant consumes Roughness exclusively via
  // PMREM. Its geometric derivative correction is zero on the flat disc.
  // Assign the same guest property in the environment setup, retaining the
  // original variant builder for an unfamiliar lighting graph.
  const roughness=planarRoughness(node);
  if (roughness!==undefined) local.setupVariants=()=>{};
  const tint=node.colorNode,blend=tint?.aNode;
  if (tint?.op==="*" && blend?.method==="mix" && blend.aNode?.node?.isTextureNode &&
      blend.bNode?.node?.value===blend.aNode.node.value && blend.cNode?.isConstNode) {
    local.colorNode=blend.aNode.mul(tint.bNode);
  }
  local.setupEnvironment=function(b:any){
    const env=node.setupEnvironment.call(this,b);
    if (!env?.setup) return env;
    const original=env.setup;
    env.setup=function(builder:any) {
      const c=builder.context,ibl=c.iblIrradiance,radiance=c.radiance;
      if (!ibl?.addAssign) return original.call(this,builder);
      if (roughness!==undefined && radiance?.addAssign) {
        c.radiance={addAssign:(expression:any)=>{
          const env=expression?.node?.aNode;
          const level=env?.node?.type==="PMREMNode" && env.value?.getTextureLevel?.();
          if (level?.type==="PropertyNode" && level.name==="Roughness" && level.assign) level.assign(roughness);
          else node.setupVariants.call(local,builder);
          return radiance.addAssign(expression);
        }};
      }
      c.iblIrradiance={addAssign:(expression:any)=>{
        if (!expression?.toVarying) return ibl.addAssign(expression);
        stats.vertexIBL++;
        return ibl.addAssign(expression.toVarying());
      }};
      try {return original.call(this,builder);}
      finally {c.iblIrradiance=ibl;c.radiance=radiance;}
    };
    return env;
  };
}

const plainDepth={colorNode:null,depthNode:null,positionNode:null};
function callbacks(o:any,m:any) {
  return Object.hasOwn(o,"onBeforeShadow") || Object.hasOwn(o,"onAfterShadow") ||
    Object.hasOwn(o,"onBeforeRender") || Object.hasOwn(o,"onAfterRender") || Object.hasOwn(m,"onBeforeRender");
}
export function installDerby(renderer:any,boot:any) {
  if (boot?.game?.trial!=="derby" || boot.preset!=="rapid" || profiles.has(renderer)) return;
  const list=renderer._renderObjects,library=renderer.library;
  const from=library?.fromMaterial,depth=renderer._getShadowNodes;
  if (!list || !from || !depth || !renderer.shadowMap) return;
  const stats:Stats={maps:0,floors:0,surfaces:0,shadowLists:0,shadowsSkipped:0,opaqueDepth:0,litVariants:0,
    trimGroups:0,trimSkipped:0,instances:0,culled:0,instanceWrites:0,sky:0,particles:0,vertexIBL:0,tone:0};
  profiles.set(renderer,stats);
  const scenes=new WeakSet<object>();
  const known=new WeakMap<object,Surface|null>();
  const atmosphere=new WeakSet<object>(),particles=new WeakSet<object>();
  let Attribute:any,Uniform:any;
  let reported=0,last=-Infinity;
  function classify(o:any,g:any,m:any) {
    if (sky(o,m)) atmosphere.add(m);
    if (o.isInstancedMesh && g.attributes.pAlpha && sharedParticleSample(m)) particles.add(m);
    if (!o.isMesh || o.isSkinnedMesh || !solid(m)) return null;
    const floor=arenaNormal(o,g,m);
    if (floor) {
      stats.floors++;
      return {vehicle:false,floor,source:m.normalNode};
    }
    if (m.normalNode || !m.normalMap?.isTexture || !m.map?.isTexture || m.side!==2 || m.bumpMap) return null;
    const vehicle=!!g.attributes?.dmg && m.colorNode?.method==="mix";
    if (vehicle && m.colorNode.cNode?.aNode?.aNode?.type==="AttributeNode" &&
        m.colorNode.cNode.bNode?.isUniformNode) {
      Attribute=m.colorNode.cNode.aNode.aNode.constructor;
      Uniform=m.colorNode.cNode.bNode.constructor;
    }
    if (!vehicle && (!o.isInstancedMesh || !o.castShadow || !o.receiveShadow || m.colorNode)) return null;
    stats.surfaces++;
    return {vehicle};
  }

  // Lower the directional map budget before the first allocation. Never
  // resize a live attachment or throttle dynamic contact-shadow updates.
  for (const key of ["compileAsync","render"]) {
    const next=renderer[key];
    if (!next) continue;
    renderer[key]=function(scene:any,...args:any[]) {
      if (scene?.isScene && !scenes.has(scene)) {
        scenes.add(scene);
        scene.traverse((light:any)=>{
          const s=light.isDirectionalLight&&light.castShadow&&light.shadow;
          if (!s || s.map || s.mapSize.width!==s.mapSize.height || s.mapSize.width<=512 || s.filterNode) return;
          s.mapSize.set(512,512);
          stats.maps++;
        });
      }
      return next.call(this,scene,...args);
    };
  }

  function surface(this:any,material:any){
    const node=from.call(this,material);
    if (node && atmosphere.has(material) && Attribute && Uniform) return skyView(node,Attribute,Uniform,stats);
    if (node && particles.has(material) && sharedParticleSample(material)) {
      // Use one RGBA sample instead of sampling RGB and alpha separately.
      const local=Object.create(node),opacity=material.opacityNode;
      local.colorNode=material.colorNode.node;
      local.opacityNode=opacity.aNode.bNode.mul(opacity.bNode);
      stats.particles++;
      return local;
    }
    const role=known.get(material);
    if (!role || !node?.setupNormal || !node.setupLightingModel || !solid(material)) return node;
    if (role.floor ? material.normalNode!==role.source :
      material.normalNode || material.bumpMap || !material.normalMap || !material.map) return node;
    // This is a builder-local view. Keep the guest's light nodes, fog,
    // damage color, image-based diffuse and glossy reflections. Directional
    // specular is redundant at this level of detail.
    const local=Object.create(node);
    if (role.floor) arenaView(node,local,stats);
    local.setupLightingModel=function(builder:any) {
      const lights=node.setupLightingModel.call(this,builder);
      if (lights?.specular===true) lights.specular=false;
      return lights;
    };
    local.setupNormal=function(builder:any){
      if (role.floor) return role.floor;
      const n=node.setupNormal.call(this,builder);
      // Resolve the guest's normal accessor against an untextured surface.
      // No source texture or material is detached from the scene.
      return n?.scope==="normal" && n.context ? n.context({material:{}}) : n;
    };
    stats.litVariants++;
    return local;
  }

  let exposure:any;
  library.fromMaterial=function(material:any){
    const base=surface.call(this,material);
    if (!Uniform || !base?.setupOutput || material.isShadowPassMaterial) return base;
    const local=Object.create(base);
    local.setupOutput=function(builder:any,color:any) {
      const output=base.setupOutput.call(this,builder,color);
      const r=builder.renderer;
      if (!output?.isRenderOutputNode || r.getRenderTarget() || !Number.isFinite(r.toneMappingExposure)) return output;
      if (!exposure) {
        exposure=new Uniform(r.toneMappingExposure);
        exposure.onRenderUpdate(({renderer}:any)=>renderer.toneMappingExposure);
      }
      const result=mobileTone(output,exposure,!material.transparent && !material.alphaToCoverage);
      if (result!==output) stats.tone++;
      return result;
    };
    return local;
  };

  renderer._getShadowNodes=function(m:any) {
    // Non-transmitting opaque depth never reads shadow alpha. Skip both
    // map alpha and damage-tint alpha where no discard or mask is possible.
    if (known.get(m) && !this.shadowMap.transmitted && solid(m)) {
      stats.opaqueDepth++;
      return plainDepth;
    }
    return depth.call(this,m);
  };

  const bodies=new Set<any>();
  const casters:any[]=[];
  renderer._renderObjects=function(items:any[],camera:any,scene:any,...args:any[]) {
    const shadow=scene?.overrideMaterial?.isShadowPassMaterial===true && !this.shadowMap.transmitted;
    for (let i=0;i<items.length;i++) {
      const {material:m,geometry:g,object:o}=items[i];
      let role=known.get(m);
      if (role===undefined) {
        role=classify(o,g,m);
        known.set(m,role);
      }
      if (shadow && role?.vehicle && o.receiveShadow && o.castShadow && g.attributes.dmg &&
          !items[i].group && g.index?.count>=8000) bodies.add(m);
    }
    if (!shadow) return list.call(this,items,camera,scene,...args);
    stats.shadowLists++;
    try {
      // Interior and trim share their body's damage material. Keep every
      // visible piece in the main pass and the complete body silhouette in
      // the shadow pass. Fall back if its body is absent from this view.
      for (let i=0;i<items.length;i++) {
        const item=items[i],o=item.object,g=item.geometry,m=item.material;
        if (bodies.has(m) && o.castShadow && !o.receiveShadow && g.attributes.dmg &&
            g.index?.count<=3072 && !item.group && !callbacks(o,m) && solid(m)) stats.shadowsSkipped++;
        else casters.push(item);
      }
      if (boot.diagnostic && reported<5 && performance.now()-last>=4000) {
        last=performance.now();reported++;
        (globalThis as any).__androidPost?.(JSON.stringify({type:"diagnostic",derby:{...stats}}));
      }
      return list.call(this,casters,camera,scene,...args);
    } finally {
      bodies.clear();
      casters.length=0;
    }
  };
  installMainList(renderer,stats);
}

// The vehicle trim shares live vertex buffers. Concatenate indices only for
// adjacent opaque draws with bit-identical transforms. A rotating wheel or
// newly detached panel automatically leaves the group on the next render.
type Trim={
  item:any; parts:Array<{geometry:any;index:any;version:number}>; release:()=>void;
};
function installMainList(renderer:any,stats:Stats) {
  const batches=new WeakMap<object,Trim[]>();
  const active=new Set<Trim>();
  const draw=renderer._renderObjects;
  const visible=visibleInstances(renderer,stats);
  const pool:any[]=[];
  let rendering=false;

  function eligible(row:any) {
    const o=row.object,m=row.material,g=row.geometry,index=g.index;
    if (!g.attributes.dmg || row.group || o.receiveShadow || o.type!=="Mesh" ||
        g.type!=="BufferGeometry" || g.groups.length || g.indirect || o.isInstancedMesh ||
        o.isSkinnedMesh || o.isBatchedMesh || o.occlusionTest || !index || !index.count || index.count>3072 ||
        index.count%3 || index.itemSize!==1 || index.usage!==35044 || !(index.array instanceof Uint16Array) ||
        g.drawRange.start!==0 || g.drawRange.count<index.count || callbacks(o,m) || !solid(m)) return false;
    const c=m.colorNode;
    return c?.method==="mix" && c.aNode?.op==="*" && c.aNode.aNode?.node?.isTextureNode &&
      c.aNode.bNode?.isUniformNode && c.bNode?.type==="ConstNode" && c.cNode?.bNode?.isUniformNode &&
      c.cNode?.method==="max" && c.cNode.aNode?.aNode?.type==="AttributeNode" &&
      !m.vertexNode && !m.contextNode && !m.stencilWrite && !m.sideNode &&
      !o.morphTargetInfluences;
  }
  function compatible(a:any,b:any) {
    if (a.material!==b.material || a.clippingContext!==b.clippingContext ||
        a.groupOrder!==b.groupOrder || a.renderOrder!==b.renderOrder ||
        a.object.layers.mask!==b.object.layers.mask || !eligible(b)) return false;
    const x=a.geometry.attributes,y=b.geometry.attributes;
    return x.position===y.position && x.normal===y.normal && x.uv===y.uv && x.dmg===y.dmg &&
      a.object.matrixWorld.equals(b.object.matrixWorld);
  }
  function make(items:any[],start:number,end:number,variants:Trim[]) {
    const a=items[start],o=a.object,g=a.geometry;
    if (active.size>=96 || variants.length>=3 || !g.attributes.position ||
        !g.attributes.normal || !g.attributes.uv) return;
    const parts:Trim["parts"]=[];let count=0;
    for (let i=start;i<end;i++) {
      const shape=items[i].geometry,index=shape.index;
      if (Object.keys(shape.attributes).length!==4 || Object.keys(shape.morphAttributes).length) return;
      parts.push({geometry:shape,index,version:index.version});
      count+=index.count;
    }
    const indices=new Uint16Array(count);
    let offset=0;
    for (const p of parts) {
      indices.set(p.index.array,offset);
      offset+=p.index.count;
    }
    const geometry=new g.constructor();
    for (const key of ["position","normal","uv","dmg"]) geometry.setAttribute(key,g.attributes[key]);
    geometry.setIndex(new g.index.constructor(indices,1));
    const object=new o.constructor(geometry,a.material);
    object.layers.mask=o.layers.mask;
    object.castShadow=o.castShadow;
    object.frustumCulled=o.frustumCulled;
    const entry:Trim={
      parts,item:{...a,object,geometry},
      release(){
        if (!active.delete(entry)) return;
        variants.splice(variants.indexOf(entry),1);
        if (!variants.length) batches.delete(g);
        for (const p of parts) p.geometry.removeEventListener("dispose",entry.release);
        object.material.removeEventListener("dispose",entry.release);
        // The merged index is ours. The source still owns the other buffers.
        geometry.attributes={};
        geometry.dispose();
      }
    };
    for (const p of parts) p.geometry.addEventListener("dispose",entry.release);
    object.material.addEventListener("dispose",entry.release);
    variants.push(entry);
    batches.set(g,variants);active.add(entry);stats.trimGroups++;
    return entry;
  }
  function combine(items:any[],start:number,end:number) {
    const a=items[start],g=a.geometry;
    let entry:Trim|undefined;
    // A car has a few stable combinations as parts detach. Bound the
    // number of variants and never rebuild an animated index every frame.
    const variants=batches.get(g)??[];
    for (const cached of variants) {
      if (cached.parts.length!==end-start || cached.item.material!==a.material) continue;
      let n=0;
      while (n<cached.parts.length && cached.parts[n].geometry===items[start+n].geometry) n++;
      if (n===cached.parts.length) {entry=cached;break;}
    }
    entry??=make(items,start,end,variants);
    if (!entry) return;
    const attrs=entry.item.geometry.attributes;
    if (attrs.position!==g.attributes.position || attrs.normal!==g.attributes.normal ||
        attrs.uv!==g.attributes.uv || attrs.dmg!==g.attributes.dmg) return;
    for (let j=0;j<entry.parts.length;j++) {
      const p=entry.parts[j];
      if (p.geometry!==items[start+j].geometry || p.index!==p.geometry.index || p.index.version!==p.version) return;
    }
    const {item}=entry;
    item.clippingContext=a.clippingContext;
    item.renderOrder=a.renderOrder;
    item.groupOrder=a.groupOrder;
    item.z=a.z;
    item.object.matrixWorld.copy(a.object.matrixWorld);
    item.object.layers.mask=a.object.layers.mask;
    item.object.renderOrder=a.object.renderOrder;
    stats.trimSkipped+=end-start-1;
    return item;
  }

  renderer._renderObjects=function(rows:any[],camera:any,scene:any,...args:any[]) {
    if (rendering || rows.length<2 || scene?.overrideMaterial || this._compilationPromises ||
        this.getRenderTarget?.() || this.getRenderObjectFunction?.() || args[1])
      return draw.call(this,rows,camera,scene,...args);
    rendering=true;
    try {
      let first=true,background:any;
      for (let i=0;i<rows.length;) {
        const a=rows[i];
        // Far-depth sky never writes depth. Submit after the opaque arena
        // so early depth testing can skip the covered pixels.
        if (!background && sky(a.object,a.material)) {
          background=a;i++;continue;
        }
        if (a.object.isInstancedMesh) {
          const selected=visible(a,camera,first);
          if (selected!==a) first=false;
          if (selected) pool.push(selected);
          i++;continue;
        }
        let end=i+1;
        if (eligible(a)) while (end<rows.length && compatible(a,rows[end])) end++;
        const item=end>i+1 && combine(rows,i,end);
        if (item) pool.push(item);
        else for (let j=i;j<end;j++) pool.push(rows[j]);
        i=end;
      }
      if (background) pool.push(background);
      return draw.call(this,pool,camera,scene,...args);
    } finally {
      rendering=false;
      pool.length=0;
    }
  };
  const dispose=renderer.dispose;
  renderer.dispose=function(...args:any[]) {
    for (const group of active) group.release();
    return dispose?.apply(this,args);
  };
}

// r187 culls an InstancedMesh as one large sphere. The arena's stands and
// perimeter surround the camera, so compact only the visible instances in a
// private transform buffer. Keep the original geometry and instance order.
function visibleInstances(renderer:any,stats:Stats) {
  const cache=new WeakMap<object,any>();
  const live=new Set<any>();
  const dispose=renderer.dispose;
  renderer.dispose=function(...args:any[]){
    for (const record of live) record.release();
    return dispose?.apply(this,args);
  };
  let frustum:any,projection:any,sphereTmp:any;
  const planes=new Float64Array(24);
  function record(o:any,g:any,m:any) {
    const count=o.count;
    const mesh=new o.constructor(g,m,count);
    mesh.receiveShadow=o.receiveShadow;
    mesh.castShadow=o.castShadow;
    const v:any={mesh,count,bounds:new Float64Array(count*4),
      transformed:o.matrixWorld.clone(),local:g.boundingSphere.clone(),version:-1,
      source:o.instanceMatrix,selection:new Int32Array(count),length:-1,
      row:{object:mesh,material:m,geometry:g,group:null},release(){
        if (!live.delete(v)) return;
        cache.delete(o);
        o.removeEventListener("dispose",v.release);
        g.removeEventListener("dispose",v.release);
        mesh.dispose();
      }};
    live.add(v);cache.set(o,v);
    o.addEventListener("dispose",v.release);
    g.addEventListener("dispose",v.release);
    return v;
  }
  return function visible(row:any,camera:any,first:boolean) {
    const {object:o,geometry:g,material:m}=row;
    if (!o.isInstancedMesh || !camera || camera.isArrayCamera || !camera.projectionMatrix || !o.frustumCulled ||
        o.count<4 || o.count>256 || o.instanceColor || o.morphTexture || row.group || !g.boundingSphere ||
        o.occlusionTest || m.type!=="MeshStandardMaterial" || !solid(m) || callbacks(o,m) ||
        !o.receiveShadow || !o.castShadow || !(o.instanceMatrix?.array instanceof Float32Array) ||
        !renderer.drawingPipeline?._frustum) return row;
    const v=cache.get(o)??record(o,g,m);
    if (v.count!==o.count || v.source!==o.instanceMatrix || v.row.geometry!==g || v.mesh.material!==m) return row;
    if (first || !frustum) {
      frustum??=renderer.drawingPipeline._frustum.clone();
      projection??=camera.projectionMatrix.clone();
      projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projection,camera.coordinateSystem,camera.reversedDepth);
      const fp=frustum.planes;
      for (let i=0,k=0;i<6;i++,k+=4) {
        const p=fp[i],n=p.normal;
        planes[k]=n.x;planes[k+1]=n.y;planes[k+2]=n.z;planes[k+3]=p.constant;
      }
    }
    const transform=o.matrixWorld,buf=o.instanceMatrix.array;
    const b=v.bounds;
    let changed=false;
    if(v.version!==v.source.version || !v.transformed.equals(transform) || !v.local.equals(g.boundingSphere)) {
      v.version=v.source.version;
      v.transformed.copy(transform);
      v.local.copy(g.boundingSphere);
      sphereTmp??=g.boundingSphere.clone();
      for(let i=0,t=0;i<o.count;i++,t+=4){
        projection.fromArray(buf,i*16).premultiply(transform);
        sphereTmp.copy(v.local).applyMatrix4(projection);
        b[t]=sphereTmp.center.x;
        b[t+1]=sphereTmp.center.y;
        b[t+2]=sphereTmp.center.z;
        b[t+3]=-sphereTmp.radius;
      }
      changed=true;
    }
    let count=0;
    const p0=planes[0],p1=planes[1],p2=planes[2],p3=planes[3];
    const p4=planes[4],p5=planes[5],p6=planes[6],p7=planes[7];
    const p8=planes[8],p9=planes[9],p10=planes[10],p11=planes[11];
    const p12=planes[12],p13=planes[13],p14=planes[14],p15=planes[15];
    const p16=planes[16],p17=planes[17],p18=planes[18],p19=planes[19];
    const p20=planes[20],p21=planes[21],p22=planes[22],p23=planes[23];
    for (let i=0,t=0;i<o.count;i++,t+=4) {
      const x=b[t],y=b[t+1],z=b[t+2],negR=b[t+3];
      if (p0*x+p1*y+p2*z+p3<negR ||
          p4*x+p5*y+p6*z+p7<negR ||
          p8*x+p9*y+p10*z+p11<negR ||
          p12*x+p13*y+p14*z+p15<negR ||
          p16*x+p17*y+p18*z+p19<negR ||
          p20*x+p21*y+p22*z+p23<negR) continue;
      if(v.selection[count]!==i) {v.selection[count]=i;changed=true;}
      count++;
    }
    stats.instances+=o.count;
    stats.culled+=o.count-count;
    if(!count || count===o.count) {
      v.length=-1;
      return count?row:null;
    }
    const mesh=v.mesh;
    if(changed || count!==v.length){
      v.length=mesh.count=count;
      const out=mesh.instanceMatrix.array;
      for(let i=0;i<count;i++) {
        const k=v.selection[i]*16;
        out.set(buf.subarray(k,k+16),i*16);
      }
      mesh.instanceMatrix.needsUpdate=true;
      stats.instanceWrites++;
    }
    mesh.matrixWorld.copy(transform);
    mesh.layers.mask=o.layers.mask;
    mesh.renderOrder=o.renderOrder;
    v.row.clippingContext=row.clippingContext;
    return v.row;
  };
}
