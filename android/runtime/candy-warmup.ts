// Pinned Candy v4 uses a plain camera and three placeholder meshes to
// precompile a coating pass. It later ping-pongs RGBA8 textures without
// depth. r187 specializes textureLoad's Y convention and the depth layout
// at compile time, so compiling null samplers against the screen misses
// both real pipelines the first time the older layers are flattened.
const entry = "28690137a48ef10e9c93f8be7601868d4ad2cf220ffa07679a9ddd42f34aeee0";
const installed = new WeakSet<object>();

function callbacks(o: any) {
  return Object.hasOwn(o, "onBeforeRender") || Object.hasOwn(o, "onAfterRender");
}

function coating(scene: any, camera: any) {
  if (camera?.type !== "Camera" || !scene?.isScene || scene.children.length !== 3 ||
      scene.background || scene.overrideMaterial || callbacks(scene)) return;
  const [quad, front, back] = scene.children;
  const geometry = front.geometry;
  const a = geometry?.attributes;
  if (quad.geometry?.type !== "PlaneGeometry" || geometry !== back.geometry || geometry?.index ||
      !a || a.position?.count !== 3 || a.dip?.itemSize !== 4 || a.under) return;
  const slots: Array<{value: any}> = [];
  for (const obj of scene.children) {
    const m = obj.material;
    if (obj.type !== "Mesh" || obj.children.length || !obj.visible || !m?.isShaderMaterial ||
        !m.visible || m.transparent || callbacks(obj) || callbacks(m)) return;
    const empty = Object.values<any>(m.uniforms).filter(u => u?.value === null);
    if (empty.length !== 1) return;
    slots.push(empty[0]);
  }
  return { geometry, slots };
}

// The glaze and shell materials exist at launch, but their placeholder
// geometry has only positions and normals. Use three zero vertices with
// the eventual attribute formats. These meshes are only compilation work
// items. They are never attached to the scene or submitted for drawing.
function layer(T: any, material: any, shell: boolean) {
  const geometry = new T.BufferGeometry();
  const sizes: Record<string, number> = shell
    ? {position:3, normal:3, dip:4, rest:2, frost:1, wall:1}
    : {position:3, normal:3, dip:4, under:2};
  for (const [name, size] of Object.entries(sizes))
    geometry.setAttribute(name, new T.BufferAttribute(new Float32Array(size * 3), size));
  geometry.setIndex(new T.BufferAttribute(new Uint32Array([0,1,2]), 1));
  const obj = new T.Mesh(geometry, material);
  obj.castShadow = true;
  obj.receiveShadow = shell;
  const dispose = () => {
    material.removeEventListener("dispose", dispose);
    geometry.dispose();
  };
  material.addEventListener("dispose", dispose);
  return obj;
}

function hiddenMaterials(T: any, scene: any) {
  const materials = new Set();
  const props: any[] = [], layers: any[] = [];
  let shape: any;
  scene.traverse((o: any) => {
    const m = o.material, a = o.geometry?.attributes;
    if (o.type !== "Mesh" || !m?.isMeshStandardMaterial || !m.visible || m.transparent ||
        o.isSkinnedMesh || o.isInstancedMesh || !a || callbacks(o) || callbacks(m) || materials.has(m)) return;
    if (!o.visible && m.isMeshPhysicalMaterial && Object.hasOwn(m, "onBeforeCompile") &&
        m.side === T.DoubleSide && a.position?.count === 3 && !a.dip) layers.push(o);
    else if (!o.visible && o.castShadow && m.isMeshPhysicalMaterial && a.front?.itemSize === 1) shape = o;
    else if (a.uv && (o.parent?.visible === false || (!o.visible && o.castShadow && !o.receiveShadow))) props.push(o);
    else return;
    materials.add(m);
  });
  if (!shape || layers.length !== 2 || layers[0].geometry !== layers[1].geometry || props.length !== 5) return;
  const priority = (o: any) => Object.hasOwn(o.material, "onBeforeCompile") ? 0 :
    o.material.isMeshPhysicalMaterial ? 1 : 2;
  props.sort((a,b) => priority(a) - priority(b));
  return [shape, layer(T, layers[0].material, false), ...props, layer(T, layers[1].material, true)];
}

// Append the still-hidden shapes to Three's own compile queue. Keep its
// inter-item scheduler. Finishing a single graph before yielding prevents
// the first draw from racing an incomplete build of exactly that graph.
async function prepareHidden(r: any, scene: any, camera: any, work: any[], compile: Function) {
  const pipeline = r.drawingPipeline, nodes = r._nodes;
  const finish = pipeline.finishRenderList, get = nodes.getForRenderAsync;
  const extras = new Set(work);
  let appended = false;
  const append = function(this: any, list: any) {
    if (!appended && r._precompilationState && Array.isArray(r._compilationPromises) &&
        r._handleObjectFunction === r._createObjectPipeline && r._currentRenderContext &&
        list.scene === scene && list.camera === camera && !r.getRenderTarget()) {
      appended = true;
      for (const o of work)
        list.push(o, o.geometry, o.material, 0, 0, null, r._currentRenderContext.clippingContext);
    }
    return finish.call(this, list);
  };
  const build = function(this: any, ro: any, ...args: any[]) {
    if (appended && ro.scene === scene && extras.has(ro.object)) return Promise.resolve(this.getForRender(ro));
    return get.call(this, ro, ...args);
  };
  pipeline.finishRenderList = append;
  nodes.getForRenderAsync = build;
  try {
    return await compile.call(r, scene, camera);
  } finally {
    if (pipeline.finishRenderList === append) pipeline.finishRenderList = finish;
    if (nodes.getForRenderAsync === build) nodes.getForRenderAsync = get;
  }
}

export function installCandyWarmup(r: any, boot: any) {
  const game = boot?.game;
  const T = (globalThis as any).THREE;
  if (game?.trial !== "candy" || game.revision?.modules?.[game.entry]?.sha256 !== entry ||
      (boot.preset !== "mobile" && boot.preset !== "rapid") || boot.tune === "stock" ||
      !T?.RenderTarget || !r.backend?.isWebGPUBackend || !r.compileAsync || installed.has(r)) return;
  installed.add(r);
  const compile = r.compileAsync;
  let prepared = false;
  r.compileAsync = async function(scene: any, camera: any, ...args: any[]) {
    if (args.length || !this.hasInitialized() || this._precompilationState || this.getRenderTarget() ||
        this.getMRT() || this.getOutputRenderTarget() || this.xr?.isPresenting)
      return compile.call(this, scene, camera, ...args);
    if (!prepared && scene?.isScene && camera?.isPerspectiveCamera && this._createObjectPipeline &&
        this.drawingPipeline?.finishRenderList &&
        this._nodes?.getForRenderAsync && this._nodes.getForRender) {
      const work = hiddenMaterials(T, scene);
      if (work) {
        prepared = true;
        return prepareHidden(this, scene, camera, work, compile);
      }
    }
    const pass = coating(scene, camera);
    if (!pass) return compile.call(this, scene, camera);

    // Synchronous scratch pass: no temporary binding survives a yield, and
    // the real materials, draw objects and node cache stay in use. The extra
    // two-channel attribute matches the final geometry's structural key.
    const read = new T.RenderTarget(2, 2, {depthBuffer: false});
    const write = new T.RenderTarget(2, 2, {depthBuffer: false});
    const face = this.getActiveCubeFace(), level = this.getActiveMipmapLevel();
    try {
      this.initRenderTarget(read);
      pass.geometry.setAttribute("under", new T.BufferAttribute(new Float32Array(6), 2));
      for (const slot of pass.slots) slot.value = read.texture;
      this.setRenderTarget(write);
      this.render(scene, camera);
    } finally {
      for (const slot of pass.slots) slot.value = null;
      pass.geometry.deleteAttribute("under");
      this.setRenderTarget(null, face, level);
      read.dispose();
      write.dispose();
    }
  };
}
