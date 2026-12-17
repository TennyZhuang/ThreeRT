import * as T from "three/webgpu";

type Target = NonNullable<ReturnType<T.WebGPURenderer["getRenderTarget"]>>;
type View = { target: Target; scene: T.Object3D; camera: T.Camera };
type Write = View & { epoch: number; ambiguous: boolean };
type Link = {
  isPassTextureNode?: boolean; passNode?: T.PassNode; textureName?: string; previousTexture?: boolean;
  isTextureNode?: boolean; value?: T.Texture;
};
type Sources = { version: number; passes: T.PassNode[]; textures: Link[] };

export function isRayTracingView(target: Target | null) {
  return !target || target.texture?.userData?.threeRTMainView === true;
}

// Walk the public output graph once per revision. Never run TSL closures to
// discover their inputs. Keep nodes, not textures: passes can swap targets.
function sources(root: T.Node): Sources {
  const passes = new Set<T.PassNode>(), textures: Link[] = [];
  const seen = new Set<T.Node>(), todo = [root];
  while (todo.length) {
    const node = todo.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const link = node as Link;
    if (node instanceof T.PassNode) {
      if (node.scope === T.PassNode.COLOR) passes.add(node);
    } else if (link.isPassTextureNode && link.passNode instanceof T.PassNode) {
      // Sampling just a depth, velocity or previous-frame attachment does
      // not request the pass's current lit color.
      if (link.passNode.scope === T.PassNode.COLOR && !link.previousTexture &&
          (link.textureName ?? link.value?.name) === "output") passes.add(link.passNode);
    } else {
      if (link.isTextureNode && !link.isPassTextureNode) textures.push(link);
      for (const child of node.getChildren()) todo.push(child);
    }
  }
  return {version:root.version,passes:[...passes],textures};
}

// A single owner per renderer. A PassNode draws *inside* the final QuadMesh
// render, so it can be recognized on frame one. With a manually filled HDR
// target the producing draw has already happened. Learn only from an actual
// presentation and require the same scene, camera and target on reuse.
export class HybridViews {
  private readonly graphs = new WeakMap<T.Node,Sources>();
  private readonly writes = new WeakMap<Target,Write>();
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
    if (!this.inside) {
      if (!target) {
        this.next = undefined;
        this.epoch++;
      } else {
        const write = this.writes.get(target);
        if (write && write.epoch === this.epoch) {
          if (write.camera !== camera || write.scene !== scene) write.ambiguous = true;
        } else {
          this.writes.set(target,{ target, scene, camera, epoch:this.epoch, ambiguous:false });
        }
      }
    }
    return this.matches(target,scene,camera);
  }

  private select(root: T.Node, renderer: T.WebGPURenderer) {
    let graph = this.graphs.get(root);
    if (!graph || graph.version !== root.version) {
      graph = sources(root);
      this.graphs.set(root,graph);
    }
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
      if (node.value !== target.texture || (target.texture as T.DepthTexture).isDepthTexture ||
          !target.depthBuffer || target.depth !== 1 || target.scissorTest || (target.texture as T.CubeTexture).isCubeTexture) continue;
      const write = this.writes.get(target);
      if (!write || write.ambiguous || write.epoch !== this.epoch) continue;
      renderer.getDrawingBufferSize(this.size);
      if (target.width !== this.size.x || target.height !== this.size.y) continue;
      if (view) return;
      view = write;
    }
    return view;
  }

  present(renderer: T.WebGPURenderer, quad: T.QuadMesh, draw: () => void) {
    if (this.inside || renderer.getRenderTarget()) return draw();
    const root = (quad.material as T.NodeMaterial).fragmentNode;
    let view: View | undefined;
    if (root?.isNode) {
      // Custom third-party nodes sometimes need a live builder even to
      // enumerate children. Preserve their normal render in that case.
      try { view = this.select(root,renderer); }
      catch { this.graphs.delete(root); }
    }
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
