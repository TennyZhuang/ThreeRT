import * as THREE from "three/webgpu";
import { frontFacing, mrt, negateOnBackSide, normalWorldGeometry, output, positionWorld, uniform, vec3, vec4 } from "three/tsl";
import { cutout as hasCutout, type Surface } from "./hybrid-sections.ts";
import { sourceGraph } from "./hybrid-source.ts";
import {
  packNormal,
  createReceiver,
  receiverRoughness,
  reflectionSurface,
  syncReceiver,
  updatesMaterial,
} from "./hybrid-receiver.ts";
import type { MotionTable } from "./hybrid-temporal.ts";

type Entry = {
  frame: number;
  view: number;
  version: number;
  material: THREE.MeshBasicNodeMaterial | THREE.MeshStandardNodeMaterial;
  origin?: THREE.Node | null;
};

// Three invokes these callbacks for every renderer.render/renderObject.
// The geometry pass is internal: a second call can advance simulation,
// render a portal recursively, or hand a game's uniforms a normal material.
// Restore even inherited properties and their exact descriptors on failure.
export function mutePrepassCallbacks(object: THREE.Object3D) {
  const proto = THREE.Object3D.prototype;
  if (object.onBeforeRender === proto.onBeforeRender && object.onAfterRender === proto.onAfterRender) return;
  const restore: (()=>void)[] = [];
  for (const key of ["onBeforeRender","onAfterRender"] as const) {
    if (object[key] === proto[key]) continue;
    const d = Object.getOwnPropertyDescriptor(object,key);
    if (d && !d.configurable && !d.writable) continue;
    if (!d && !Object.isExtensible(object)) continue;
    Object.defineProperty(object,key,{value:proto[key],configurable:d?.configurable ?? true,writable:true});
    restore.push(()=>{ if (d) Object.defineProperty(object,key,d); else Reflect.deleteProperty(object,key); });
  }
  return () => { for (const reset of restore) reset(); };
}

// Keep each attachment at a stable index. The last slot is optional and
// contains the shading normal, width and response for reflection rays only.
// Name even the single output. Three keys a render context by MRT identity
// and color layout, omitting depth format. A default MRT could replay a
// prepass bundle into the camera's color pass.
const combinations = Array.from({ length: 8 }, (_, mask) =>
  mrt({
    output,
    ...(mask & 1 ? { shadowDelta: vec4(0) } : {}),
    ...(mask & 2 ? { vertexDelta: vec4(0) } : {}),
    ...(mask & 4 ? { reflectionSurface: vec4(0, 0, -1, 0) } : {}),
  })
);
export function normalMRT(origins: boolean, motion: boolean, guide = false) {
  return combinations[Number(origins) + 2 * Number(motion) + 4 * Number(guide)];
}

// Thin surfaces draw a different set of objects. A separate MRT identity
// keeps their bundles independent even for two single-output targets.
export const paneMRT = mrt({ output });

export function normalTarget(origins = false, motion = false, guide = false, scalar = false) {
  const target = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    count: 1 + Number(origins) + Number(motion) + Number(guide),
    depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });
  target.texture.name = "output";
  if (origins) {
    target.textures[1].name = "shadowDelta";
    if (scalar) {
      target.textures[1].format = THREE.RedFormat;
      target.textures[1].type = THREE.FloatType;
    }
  }
  if (motion) target.textures[1 + Number(origins)].name = "vertexDelta";
  if (guide) target.textures.at(-1)!.name = "reflectionSurface";
  return target;
}

// The standard pipeline and a meshlet batch submit the same draw arguments.
type Item = Parameters<THREE.StandardDrawingPipeline["pushRenderItem"]>;
type Guide = (object: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => THREE.Material | undefined;
export class GuidePipeline extends THREE.StandardDrawingPipeline {
  private readonly guide: Guide;
  mixed = false;

  constructor(guide: Guide) {
    super();
    this.guide = guide;
  }

  override pushRenderItem(...args: Item) {
    const [list, object, geometry, source, order, z, group, clip] = args;
    const material = this.guide(object, geometry, source);
    if (material) super.pushRenderItem(list, object, geometry, material, order, z, group, clip);
    else if (!source.transparent) this.mixed = true;
  }
}

type Pulled = { source?: THREE.Material; row?: THREE.Node<"float">; surface?: THREE.Node<"float"> };

// R32F holds an exact 24-bit instance ID. Split it into three exact
// integers when custom offsets share the RGBA16F attachment. The sign
// records the raster face and w distinguishes these IDs from offsets.
function meshletSurface(surface: THREE.Node<"float">, scalar: boolean) {
  const id = scalar ? vec3(surface, 0, 0) :
    vec3(surface.mod(2048), surface.div(2048).floor().mod(2048), surface.div(4194304).floor());
  return vec4(frontFacing.select(id, id.negate()), 1);
}

const cutoutNodes = ["alphaTestNode", "maskNode", "colorNode", "opacityNode"] as const;

// Shared by side and shading for ordinary draws. A group needs the source
// material's own motion index. For cutouts use Three's normal diffuse/alpha
// setup, then replace only outputNode. fragmentNode would bypass discard.
export class NormalMaterials {
  readonly pane: boolean;
  constructor(pane = false) { this.pane = pane; }
  private readonly entries = new Map<number | string, Entry>();
  private frame = 0;
  private view = 0;
  private origins = false;
  private scalar = false;
  private attachments = false;
  private cachePerFrame = false;

  private surfaces?: ReadonlySet<THREE.Material>;

  begin(
    origins = false,
    motion = false,
    surfaces?: ReadonlySet<THREE.Material>,
    cachePerFrame = false,
    scalar = false,
    frame = this.frame + 1
  ) {
    // Age by animation frame, but synchronize once for each camera.
    this.frame = frame;
    this.view++;
    this.origins = origins;
    this.scalar = scalar;
    this.surfaces = surfaces;
    this.attachments = origins || motion || !!surfaces;
    this.cachePerFrame = cachePerFrame;
  }

  get(
    source: THREE.Material,
    geometry: THREE.BufferGeometry,
    grouped: boolean,
    motion?: MotionTable,
    discards = false,
    vertices?: { delta?: THREE.Node<"vec3">; position?: THREE.Node<"vec3"> },
    object?: THREE.Object3D,
    pulled?: Pulled
  ) {
    const delta = vertices?.delta;
    const position = vertices?.position;
    const mat = source as THREE.MeshStandardMaterial;
    const flat = !!mat.flatShading || !geometry.hasAttribute("normal");
    const cutout = hasCutout(mat) || discards;
    const id = this.origins ? pulled?.surface : undefined;
    const origin = this.origins && !this.scalar && !id ? ((source as Surface).receivedShadowPositionNode ?? null) : null;
    const surface = this.surfaces?.has(pulled?.source ?? source) && !updatesMaterial(object);
    const coat = surface && ((source as Surface).clearcoat > 0 || (source as Surface).clearcoatNode);
    const base =
      mat.side +
      (flat ? 3 : 0) +
      (grouped ? 6 : 0) +
      (cutout ? 12 : 0) +
      (this.attachments ? 24 : 0) +
      (surface ? (coat ? 96 : 48) : 0);
    const variant = grouped || cutout || origin || surface || pulled ? base + 144 * (mat.id + 1) : base;
    const key = pulled ? variant + (this.scalar ? "r" : "s") + (id?.id ?? "") + ":" + (pulled.row?.id ?? "") :
      delta || position ? variant + ":" + (delta?.id ?? "") + ":" + (position?.id ?? "") : variant;
    let entry = this.entries.get(key);
    if (!entry) {
      const normal = surface ? createReceiver(source) : new THREE.MeshBasicNodeMaterial();
      normal.side = mat.side;
      if (pulled) {
        // Indirect draws have placeholder attributes. Use the color draw's
        // vertex pulls and world matrices to produce the same surface.
        const draw = source as THREE.NodeMaterial;
        normal.contextNode = draw.contextNode;
        normal.positionNode = draw.positionNode;
      } else if (position) normal.positionNode = position;
      normal.fog = normal.toneMapped = false;
      // Geometry and coverage only. MeshBasicNodeMaterial normally sets
      // lights=true even though its outgoing color is unlit.
      normal.lights = false;
      Object.assign(normal, { flatShading: flat });
      const group = grouped ? mat : undefined;
      const width = uniform(1).onObjectUpdate(({ object }) => {
        const m = group ?? ((object as THREE.Mesh).material as THREE.MeshStandardMaterial);
        return receiverRoughness(m);
      });
      const n = flat ? normalWorldGeometry : negateOnBackSide(normalWorldGeometry);
      const metal = this.pane && uniform(0).onObjectUpdate(({ object }) => {
        const m = group ?? ((object as THREE.Mesh).material as THREE.MeshStandardMaterial);
        return m.metalness ?? 0;
      });
      const data = motion ? motion.pack(n, group, pulled?.row) : metal ? vec4(packNormal(n), metal, width) : vec4(n, width);
      if (cutout || this.attachments) normal.outputNode = data;
      else normal.fragmentNode = data;
      this.entries.set(key, (entry = { frame: -1, view: -1, version: source.version, material: normal }));
    }
    const normal = entry.material;
    if (this.cachePerFrame && entry.view === this.view) return normal;
    entry.frame = this.frame;
    entry.view = this.view;
    if (surface) {
      if (entry.version !== source.version) {
        normal.needsUpdate = true;
        entry.version = source.version;
      }
      syncReceiver(normal as THREE.MeshStandardNodeMaterial, source, cutout);
    }
    if (entry.origin !== origin) {
      entry.origin = origin;
      normal.mrtNode =
        origin || id || delta || surface
          ? mrt({
              ...(origin
                ? { shadowDelta: vec4(vec3(sourceGraph(source, origin) as THREE.Node<"vec3">).sub(positionWorld), 0) }
                : {}),
              ...(id ? { shadowDelta: meshletSurface(id, this.scalar) } : {}),
              ...(delta ? { vertexDelta: vec4(delta, 1) } : {}),
              ...(surface ? { reflectionSurface: reflectionSurface(source) } : {}),
            })
          : null;
      normal.needsUpdate = true;
    }
    if (cutout) {
      if (normal.alphaHash !== mat.alphaHash || normal.alphaToCoverage !== mat.alphaToCoverage ||
          normal.wireframe !== !!mat.wireframe) {
        normal.alphaHash = mat.alphaHash;
        normal.alphaToCoverage = mat.alphaToCoverage;
        normal.wireframe = !!mat.wireframe;
        normal.needsUpdate = true;
      }
      if (normal.map !== mat.map || normal.alphaMap !== mat.alphaMap || normal.vertexColors !== mat.vertexColors) {
        normal.map = mat.map;
        normal.alphaMap = mat.alphaMap;
        normal.vertexColors = mat.vertexColors;
        normal.needsUpdate = true;
      }
      if ((source as THREE.NodeMaterial).isNodeMaterial) {
        const graph = source as Surface;
        for (let i = 0; i < cutoutNodes.length; i++) {
          const slot = cutoutNodes[i];
          // A custom fragment replaces the entire diffuse flow. Evaluate
          // just that graph in the override so its control flow still runs.
          const value = graph.fragmentNode && discards ? (slot === "colorNode" ? graph.fragmentNode : null) : graph[slot];
          const node = value ? sourceGraph(source, value) : null;
          if (normal[slot] !== node) {
            Object.assign(normal, { [slot]: node });
            normal.needsUpdate = true;
          }
        }
      }
      normal.alphaTest = mat.alphaTest;
      normal.opacity = mat.opacity;
    }
    return normal;
  }

  end(retained?: ReadonlySet<THREE.Material>) {
    this.cachePerFrame = false;
    for (const [key, entry] of this.entries) {
      if ((typeof key === "string" || key >= 48) && this.frame - entry.frame > 1 && !retained?.has(entry.material)) {
        entry.material.dispose();
        this.entries.delete(key);
      }
    }
  }

  dispose() {
    for (const entry of this.entries.values()) entry.material.dispose();
    this.entries.clear();
  }
}
