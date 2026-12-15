// Rapid profile for 8 Seconds. Use the title's own TSL types and light
// callbacks. Only change the rendering detail, never the scene or animations.
import {mobileTone} from '../../../../raster/js/tone.ts';
const installed = new WeakMap<object,WeakSet<object>>();
const uniformCtors = new WeakMap<object,any>();

// r187 expands a weighted matrix once per normal column and separately
// transforms the bind-space position by each bone. Share the four weighted
// matrices. Keep the bind-space vector multiplication before the inverse
// bind transform to avoid amplifying rounding error close to the camera.
export function skinVertexProgram(code:string) {
  if (!code.includes('@vertex') || !code.includes('skinWeight') || code.includes('trtSkin')) return code;
  const terms=Array.from('xyzw',c=>'skinWeight.'+c+' * nodeUniform1.value[ skinIndex.'+c+' ]');
  const add=(v:string[])=>v.reduce((a,b)=>'( '+a+' + '+b+' )');
  const weights=add(terms);
  const base='let nodeConst0 = ( object.nodeUniform2 * vec4<f32>( positionLocal, 1.0 ) );';
  const sum=add(terms.map(t=>'( ( '+t+' ) * nodeConst0 )'));
  const position='positionLocal = ( object.nodeUniform0 * '+sum+' ).xyz;';
  const matrix='( ( object.nodeUniform0 * '+weights+' ) * object.nodeUniform2 )';
  const normal='mat3x3<f32>( '+[0,1,2].map(i=>matrix+'[ '+i+' ].xyz').join(', ')+' )';
  const i=code.indexOf(base), j=code.indexOf(position), k=code.indexOf(normal);
  if (i<0 || j<i+base.length || k<j+position.length || code.lastIndexOf(normal)!==k ||
      code.slice(i+base.length,j).trim()) return code;
  // Only the built-in r187 normal and tangent variants. A different graph
  // or any intervening TSL statements must keep the original program.
  const next=code.slice(j+position.length,k).trim();
  if (!/^normalLocal = normal;\s+(?:let nodeConst1 =|normalLocal = \()$/.test(next)) return code;
  return code.replace(position,
    'let trtSkin = '+weights+';\n'+
    'let trtSkinLocal = ( object.nodeUniform0 * trtSkin ) * object.nodeUniform2;\n'+
    'positionLocal = ( object.nodeUniform0 * ( trtSkin * nodeConst0 ) ).xyz;')
    .replace(normal,'mat3x3<f32>( trtSkinLocal[0].xyz, trtSkinLocal[1].xyz, trtSkinLocal[2].xyz )');
}

function findUniform(node:any,seen=new Set<any>()):any {
  if (!node || typeof node!=='object' || seen.has(node)) return null;
  if (node.isUniformNode) return node.constructor;
  seen.add(node);
  if (typeof node.getChildren==='function') {
    for (const child of node.getChildren()) {
      const ctor=findUniform(child,seen);
      if (ctor) return ctor;
    }
  }
  return null;
}

// r187 fits two sun cascades. With this camera the first starts fading at
// 69 m, beyond the arena and all its shadow casters. Set the count before
// compiling the TSL shader so both its sampling loop and the render loop use
// just the near tile. Keep its projection, texel size and edge fade intact.
function nearSun(renderer:any,scene:any,camera:any) {
  if (!scene?.isScene) return;
  const trimSun=camera?.isPerspectiveCamera && camera.far>=300;
  scene.traverse((obj:any)=>{
    if (obj.isSkyMesh && obj.cloudCoverage?.isUniformNode) {
      if (!uniformCtors.has(renderer)) uniformCtors.set(renderer,obj.cloudCoverage.constructor);
      if (obj.cloudCoverage.value>0) obj.cloudCoverage.value=0;
    }
    if (!trimSun) return;
    const shadow=obj.isSunLight && obj.castShadow && obj.shadow;
    if (!shadow?.isSunLightShadow || shadow.map || shadow.camera?.far!==300 ||
        shadow._viewportCount!==2 || shadow.getViewportCount?.()!==2) return;
    const tiles=shadow.getFrameExtents?.();
    if (tiles?.x!==2 || tiles.y!==1) return;
    shadow._viewportCount=1;
    tiles.x=1;
  });
}

// The box and both large planes have centres near the origin. Distance
// sorting can therefore shade most of the sky before the floor or the rider.
// Let the opaque meshes fill depth first, then draw the arena surface, the
// lower horizon plane and finally SkyMesh at far depth. Preserve the order
// of every other item and leave the renderer's pooled RenderList intact.
function lateBackground(renderer:any) {
  const render=renderer._renderObjects;
  if (typeof render!=='function') return;
  const ordered:any[]=[];
  renderer._renderObjects=function(items:any[],camera:any,scene:any,lights:any,pass:any) {
    for (let i=0,n=items.length;i<n;i++) {
      const o=items[i]?.object;
      if (o?.isSkyMesh && o.cloudCoverage?.isUniformNode) {
        if (!uniformCtors.has(this)) uniformCtors.set(this,o.cloudCoverage.constructor);
        if (o.cloudCoverage.value>0) o.cloudCoverage.value=0;
      }
    }
    if (ordered.length || !items.length || pass || !scene?.isScene || scene.overrideMaterial ||
        !camera?.isPerspectiveCamera || camera.isArrayCamera || this.xr?.isPresenting ||
        !this.sortObjects || this._opaqueSort || this._precompilationState ||
        this.getRenderTarget() || this.getRenderObjectFunction?.() || items[0].material.transparent)
      return render.call(this,items,camera,scene,lights,pass);

    let sky,ground,horizon;
    for (const item of items) {
      const {object:o,geometry:g,material:m}=item;
      // The rider includes an invisible, shadow-only head. Keep its
      // callbacks in place without treating it as a depth occluder.
      if (!m.colorWrite && !m.depthWrite && !m.stencilWrite && !o.occlusionTest) continue;
      if (m.transparent || !m.colorWrite || !m.depthTest || m.depthFunc!==3 || m.depthNode ||
          m.stencilWrite || m.polygonOffset || m.blending!==1 || o.occlusionTest) {
        return render.call(this,items,camera,scene,lights,pass);
      }
      if (o.isSkyMesh && g.type==='BoxGeometry' && !m.depthWrite && m.side===1 && m.vertexNode) {
        if (sky) return render.call(this,items,camera,scene,lights,pass);
        sky=item;
      } else if (!m.depthWrite) {
        return render.call(this,items,camera,scene,lights,pass);
      } else if (g.type==='PlaneGeometry' && g.parameters && !o.isInstancedMesh && !m.positionNode && !m.vertexNode) {
        const p=g.parameters;
        if (p.width===48 && p.height===34 && m.isMeshPhysicalNodeMaterial && m.normalNode?.normalMapType===1)
          ground=item;
        else if (p.width===700 && p.height===700 && m.isMeshStandardNodeMaterial)
          horizon=item;
        else continue;
      } else continue;
      if (item.group || o.renderOrder!==0 || item.groupOrder || Object.hasOwn(o,'onBeforeRender') ||
          Object.hasOwn(o,'onAfterRender') || Object.hasOwn(m,'onBeforeRender'))
        return render.call(this,items,camera,scene,lights,pass);
    }
    if (!sky || !ground) return render.call(this,items,camera,scene,lights,pass);
    for (const item of items) if (item!==sky && item!==ground && item!==horizon) ordered.push(item);
    ordered.push(ground);
    if (horizon) ordered.push(horizon);
    ordered.push(sky);
    try { return render.call(this,ordered,camera,scene,lights,pass); }
    finally { ordered.length=0; }
  };
}

export function installArena(renderer:any) {
  if (!renderer?.backend?.isWebGPUBackend || installed.has(renderer)) return;
  const albedo=new WeakSet<object>();
  installed.set(renderer,albedo);
  lateBackground(renderer);
  const lib=renderer.library, from=lib?.fromMaterial;
  if (typeof from==='function') {
    let exposure:any;
    lib.fromMaterial=function(material:any) {
      const base=from.call(this,material);
      if (!base?.setupOutput || material.isShadowPassMaterial) return base;
      let Uniform=uniformCtors.get(renderer);
      if (!Uniform) {
        Uniform=findUniform(material.colorNode)||findUniform(material.normalNode)||
          findUniform(material.roughnessNode)||findUniform(material.emissiveNode)||findUniform(material.vertexNode);
        if (Uniform) uniformCtors.set(renderer,Uniform);
      }
      const local=Object.create(base);
      const setupOutput=function(this:any,builder:any,color:any) {
        const output=base.setupOutput.call(this,builder,color);
        const r=builder.renderer;
        if (!output?.isRenderOutputNode || r.getRenderTarget() || !Number.isFinite(r.toneMappingExposure)) return output;
        let U=uniformCtors.get(renderer);
        if (!U) {
          U=findUniform(color)||findUniform(output.colorNode);
          if (U) uniformCtors.set(renderer,U);
        }
        if (!U) return output;
        if (!exposure) {
          exposure=new U(r.toneMappingExposure);
          exposure.onRenderUpdate(({renderer}:any)=>renderer.toneMappingExposure);
        }
        return mobileTone(output,exposure,!material.transparent && !material.alphaToCoverage);
      };
      Object.defineProperty(local,'setupOutput',{value:setupOutput,enumerable:false,writable:true,configurable:true});
      return local;
    };
  }
  const create=renderer.backend.createProgram;
  if (typeof create==='function') renderer.backend.createProgram=function(program:any) {
    if (program.stage!=='vertex') return create.call(this,program);
    const original=program.code;
    try {
      program.code=skinVertexProgram(original);
      return create.call(this,program);
    } finally {
      program.code=original; // r187's pipeline cache uses its original source as the key
    }
  };
  const scenes=new WeakSet<object>();
  for (const name of ['compileAsync','render']) {
    const render=renderer[name];
    if (typeof render!=='function') continue;
    renderer[name]=function(scene:any,camera:any,...args:any[]) {
      if (scene?.isScene) {
        const key=camera?.isPerspectiveCamera?scene:null;
        if (key && !scenes.has(key)) {
          scenes.add(key);
          nearSun(this,scene,camera);
        } else if (!uniformCtors.has(this)) {
          nearSun(this,scene,camera);
        }
      }
      return render.call(this,scene,camera,...args);
    };
  }

  // The arena's trilinear color and normal maps request 16x anisotropy.
  // The color map tolerates 2x, but reducing the normal map below 4x
  // visibly flattens the sand. Include the selected setting in Three's sampler
  // cache key, then leave the original Texture untouched for other users.
  const utils=renderer.backend.textureUtils;
  const sampler=utils?.updateSampler;
  if (typeof sampler!=='function') return;
  utils.updateSampler=function(binding:any) {
    const t=binding.texture;
    if (!t?.isTexture || t.isDepthTexture || t.anisotropy!==16 ||
        t.minFilter!==1008 || t.magFilter!==1006) return sampler.call(this,binding);
    const previous=t.anisotropy;
    t.anisotropy=albedo.has(t)?2:4;
    try { return sampler.call(this,binding); }
    finally { t.anisotropy=previous; }
  };
}

// On this unmodified XY plane the UV axes are the object axes. Three's
// derivative tangent frame divides both axes by the larger UV gradient.
// Its constant factors here are height / width and 1. Put them in the TSL
// scale node, keeping the live uniform, normal texture and normal transform.
export function arenaNormal(m:any,g:any,renderer?:object) {
  const params=g?.parameters, n=m?.normalNode;
  if (!m?.isMeshPhysicalNodeMaterial || m.side!==0 || m.flatShading ||
      g?.type!=='PlaneGeometry' || params?.width!==48 || params.height!==34 ||
      params.widthSegments!==1 || params.heightSegments!==1 ||
      g.attributes.tangent || g.attributes.position?.version!==0 ||
      g.attributes.normal?.version!==0 || g.attributes.uv?.version!==0 ||
      n?.type!=='NormalMapNode' || n.normalMapType!==0 || n.unpackNormalMode!=='' ||
      !n.node?.node?.isTextureNode || n.scaleNode?.type!=='JoinNode') return;
  const scale=n.scaleNode, components=scale.nodes;
  if (components?.length!==2 || !components[0]?.isUniformNode || components[0]!==components[1]) return;
  const value=components[0];
  if (renderer && !uniformCtors.has(renderer)) uniformCtors.set(renderer,value.constructor);
  const xy=new scale.constructor([value.mul(params.height/params.width),value]);
  const normal=new n.constructor(n.node,xy);
  normal.normalMapType=1; // ObjectSpaceNormalMap
  m.normalNode=normal;
  const color=m.colorNode?.aNode?.aNode?.node;
  if (renderer && color?.isTextureNode && color.value?.isTexture && color.value!==n.node.node.value)
    installed.get(renderer)?.add(color.value);
}
