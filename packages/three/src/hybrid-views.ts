import * as T from "three/webgpu";

type Target = NonNullable<ReturnType<T.WebGPURenderer["getRenderTarget"]>>;
type View = { target: Target; scene: T.Object3D; camera: T.Camera };
type Write = View & { epoch: number; ambiguous: boolean };
type Link = {
  isPassTextureNode?: boolean; passNode?: T.PassNode; textureName?: string; previousTexture?: boolean;
  isTextureNode?: boolean; value?: T.Texture;
};
type Sources = { version: number; passes: T.PassNode[]; producers: T.PassNode[]; textures: Link[]; overlays: Link[] };

export function isRayTracingView(target: Target | null) {
  return !target || target.texture?.userData?.threeRTMainView === true;
}

// Walk the public output graph once per revision. Never run TSL closures to
// discover their inputs. Keep nodes, not textures: passes can swap targets.
function sources(root: T.Node): Sources {
  const passes = new Set<T.PassNode>(), textures: Link[] = [], overlays: Link[] = [];
  const producers = new Set<T.PassNode>();
  const seen = new Set<T.Node>(), todo = [root];
  while (todo.length) {
    const node = todo.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    // Straight-alpha composition identifies its foreground by the same
    // sample supplying both the color and the blend weight. An independent
    // mask, cross-fade or additive blend still needs a unique source.
    if (node instanceof T.MathNode && node.method === T.MathNode.MIX &&
        node.cNode instanceof T.SplitNode && node.cNode.components === "w") {
      let color = node.bNode;
      if (color instanceof T.SplitNode && color.components === "xyz") color = color.node;
      if (color instanceof T.RenderOutputNode) color = color.colorNode;
      if (color instanceof T.TextureNode && color === node.cNode.node) {
        overlays.push(color);
        todo.push(node.aNode);
        continue;
      }
    }
    const link = node as Link;
    if (node instanceof T.PassNode) {
      producers.add(node);
      if (node.scope === T.PassNode.COLOR) passes.add(node);
    } else if (link.isPassTextureNode && link.passNode instanceof T.PassNode) {
      if (!link.previousTexture) producers.add(link.passNode);
      // Sampling just a depth, velocity or previous-frame attachment does
      // not request the pass's current lit color.
      if (link.passNode.scope === T.PassNode.COLOR && !link.previousTexture &&
          (link.textureName ?? link.value?.name) === "output") passes.add(link.passNode);
    } else {
      if (link.isTextureNode && !link.isPassTextureNode) textures.push(link);
      for (const child of node.getChildren()) todo.push(child);
    }
  }
  return {version:root.version,passes:[...passes],producers:[...producers],textures,overlays};
}

// A single owner per renderer. A PassNode draws *inside* the final QuadMesh
// render, so it can be recognized on frame one. With a manually filled HDR
// target the producing draw has already happened. Learn only from an actual
// presentation and require the same scene, camera and target on reuse.
export class HybridViews {
  private readonly graphs = new WeakMap<T.Node,Sources>();
  private readonly writes = new WeakMap<Target,Write>();
  private readonly samples = new WeakMap<Target,number>();
  private readonly size = new T.Vector2();
  private epoch = 0;
  private inside = false;
  private current?: View;
  private next?: View;

  matches(target: Target | null, scene: T.Object3D, camera: T.Camera) {
    if (!target) return true;
    const flag = target.texture?.userData?.threeRTMainView;
    if (flag !== undefined) return flag === true;
    const view = this.inside ? this.current : this.next;
    return !!view && view.target === target && view.scene === scene && view.camera === camera;
  }

  scene(target: Target | null, scene: T.Scene, camera: T.Camera) {
    if (target?.depthTexture) this.samples.set(target,target.samples || 1);
    if (!this.inside) {
      if (!target) {
        this.next = undefined;
        this.epoch++;
      } else {
        const write = this.writes.get(target);
        if (write && write.target === target && write.epoch === this.epoch) {
          if (write.camera !== camera || write.scene !== scene) write.ambiguous = true;
        } else {
          this.writes.set(target,{ target, scene, camera, epoch:this.epoch, ambiguous:false });
        }
      }
    }
    return this.matches(target,scene,camera);
  }

  private fullSize(target: Target, renderer: T.WebGPURenderer) {
    if (target.depth !== 1 || target.scissorTest || (target.texture as T.CubeTexture).isCubeTexture) return false;
    renderer.getDrawingBufferSize(this.size);
    return target.width === this.size.x && target.height === this.size.y;
  }

  // r187 schedules a PassNode once per frame. A quality change followed by
  // an immediate repaint can bind the old MSAA depth view to a shader that
  // now needs single-sample depth (or vice versa). Expire just this producer
  // before its consumers run. Keep the clock and all other passes intact.
  private refreshSamples(renderer: T.WebGPURenderer, graph: Sources) {
    for (const pass of graph.producers) {
      const previous = this.samples.get(pass.renderTarget);
      if (previous === undefined || previous === (pass.renderTarget.samples || 1)) continue;
      type Frame = { frameId: number; updateBeforeMap?: WeakMap<object,{frameId:number}> };
      const frame = (renderer as unknown as { _nodes?: { nodeFrame?: Frame } })._nodes?.nodeFrame;
      const cache = frame?.updateBeforeMap;
      if (frame && cache?.get(pass)?.frameId === frame.frameId) cache.delete(pass);
    }
  }

  private select(graph: Sources, renderer: T.WebGPURenderer) {
    // A texture's value can also be a lazy getter implemented by a custom
    // node. Give Three control of that graph if it needs a live builder.
    try { return this.selectView(graph,renderer); }
    catch { return; }
  }

  private selectView(graph: Sources, renderer: T.WebGPURenderer) {
    if (graph.overlays.some(node => node.value?.renderTarget?.texture.userData.threeRTMainView === true)) return;
    let view: View | undefined;
    for (const p of graph.passes) {
      const target = p.renderTarget;
      if (target.texture.userData.threeRTMainView === false) continue;
      if (view && view.target !== target) return;
      view = { target, scene:p.scene, camera:p.camera };
    }
    // A manually rendered texture blended into the output may be a map,
    // reflection or UI. Only consider a unique full-size scene source.
    for (const node of graph.textures) {
      const target = node.value?.renderTarget;
      if (!target || view?.target === target || target.texture.userData.threeRTMainView === false) continue;
      if (node.value !== target.texture || (target.texture as T.DepthTexture).isDepthTexture) continue;
      const write = this.writes.get(target);
      if (!write || write.ambiguous || write.epoch !== this.epoch || !write.target.depthBuffer ||
          this.writes.get(write.target) !== write || write.target.texture.userData.threeRTMainView === false ||
          !this.fullSize(target,renderer) || view?.target === write.target) continue;
      if (view) return;
      view = write;
    }
    return view;
  }

  private graph(renderer: T.WebGPURenderer, quad: T.QuadMesh) {
    const root = (quad.material as T.NodeMaterial).fragmentNode;
    if (root?.isNode) {
      // Custom third-party nodes sometimes need a live builder even to
      // enumerate children. Preserve their normal render in that case.
      try {
        let graph = this.graphs.get(root);
        if (!graph || graph.version !== root.version) {
          graph = sources(root);
          this.graphs.set(root,graph);
        }
        this.refreshSamples(renderer,graph);
        return graph;
      }
      catch { this.graphs.delete(root); }
    }
  }

  present(renderer: T.WebGPURenderer, quad: T.QuadMesh, draw: () => void) {
    if (this.inside) return draw();
    const target = renderer.getRenderTarget();
    const graph = this.graph(renderer,quad);
    if (target) {
      // A post-processing quad can write a depthless intermediate. Follow
      // its color back to a real scene draw in this presentation, and only
      // promote that draw if a later canvas quad actually samples the result.
      this.writes.delete(target);
      draw();
      if (!this.fullSize(target,renderer)) return;
      const view = graph && this.select(graph,renderer);
      if (!view || view.target === target) return;
      const write = this.writes.get(view.target);
      if (write && write.epoch === this.epoch && !write.ambiguous && write.target === view.target &&
          write.scene === view.scene && write.camera === view.camera && this.fullSize(write.target,renderer)) {
        this.writes.set(target,write);
      }
      return;
    }
    const view = graph && this.select(graph,renderer);
    this.inside = true;
    this.current = view;
    this.next = undefined;
    try {
      draw();
      if (view && this.writes.get(view.target) === view) this.next = view;
    } finally {
      this.epoch++;
      this.inside = false;
      this.current = undefined;
    }
  }
}

/** RT shades the normal beauty output. Three still owns the complete MRT
 * shader, attachment order, blend modes and extra per-material outputs. */
export function hasBeautyOutput(renderer: T.WebGPURenderer) {
  const mrt = renderer.getMRT();
  if (!mrt) return true;
  const target = renderer.getRenderTarget();
  return !!(target && mrt.isMRTNode && mrt.has("output") &&
    target.textures.some(t=>t.name === "output"));
}
