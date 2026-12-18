import * as THREE from "three/webgpu";
import {
  cameraViewMatrix, context, materialNormal, mrt, negateOnBackSide, normalWorldGeometry,
  output, positionWorld, subBuild, texture, uniform, vec3, vec4,
} from "three/tsl";
import { packNormal, reflectionNormal } from "./hybrid-normals.ts";
import { cutout as hasCutout, type Surface } from "./hybrid-sections.ts";
import { sourceGraph } from "./hybrid-source.ts";
import { guideRoughness, type MotionTable } from "./hybrid-temporal.ts";

type Entry = {
  frame: number;
  material: THREE.MeshBasicNodeMaterial;
  extra: THREE.MeshBasicNodeMaterial["mrtNode"];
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

// Store a delta rather than a world position to preserve precision away
// from the origin. Only direct shadow queries sample shadowDelta.
// An octahedral normal is in [-1,1]. Mark ordinary receivers with an
// out-of-range pair so they continue using their geometric normal.
const outputs = Array.from({ length: 8 }, (_, mask) => mask === 0 ? null : mrt({
  output,
  ...(mask & 1 ? { shadowDelta: vec4(0) } : {}),
  ...(mask & 2 ? { vertexDelta: vec4(0) } : {}),
  ...(mask & 4 ? { reflectionNormal: vec4(2) } : {}),
}));
export function normalMRT(origins: boolean, motion: boolean, reflections = false) {
  return outputs[Number(origins) + 2 * Number(motion) + 4 * Number(reflections)];
}
export function normalTarget(origins = false, motion = false, reflections = false) {
  const target = new THREE.RenderTarget(1,1,{
    type:THREE.HalfFloatType, count:1+Number(origins)+Number(motion)+Number(reflections),
    depthTexture:new THREE.DepthTexture(1,1,THREE.FloatType),
    minFilter:THREE.NearestFilter, magFilter:THREE.NearestFilter,
  });
  target.texture.name = "output";
  if (origins) target.textures[1].name = "shadowDelta";
  if (motion) target.textures[1+Number(origins)].name = "vertexDelta";
  if (reflections) {
    const guide = target.textures.at(-1)!;
    guide.name = "reflectionNormal";
    guide.format = THREE.RGFormat;
  }
  return target;
}

// Shared by side and shading for ordinary draws. A group needs the source
// material's own motion index. For cutouts use Three's normal diffuse/alpha
// setup, then replace only outputNode. fragmentNode would bypass discard.
export class NormalMaterials {
  private readonly entries = new Map<number|string, Entry>();
  private frame = 0;
  private origins = false;
  private attachments = false;

  begin(origins = false, motion = false) { this.frame++; this.origins = origins; this.attachments = origins || motion; }

  get(source: THREE.Material, geometry: THREE.BufferGeometry, grouped: boolean, motion?: MotionTable, discards = false, delta?:THREE.Node<"vec3">, traceGloss = false, reflections = false) {
    const mat = source as THREE.MeshStandardMaterial;
    const flat = !!mat.flatShading || !geometry.hasAttribute("normal");
    const cutout = hasCutout(mat) || discards;
    const origin = this.origins ? (source as Surface).receivedShadowPositionNode ?? null : null;
    // Use the source transform, UV channel and green roughness component.
    // Custom roughness graphs may depend on lighting or framebuffer state.
    const map = traceGloss && mat.isMeshStandardMaterial && !(source as THREE.MeshStandardNodeMaterial).roughnessNode
      ? mat.roughnessMap : null;
    const mirror = reflections && reflectionNormal(source);
    const attachments = this.attachments || reflections;
    const variant = mat.side + (flat ? 3 : 0) + (grouped ? 6 : 0) + (cutout ? 12 : 0) + (attachments ? 24 : 0) +
      (grouped || cutout || origin || map || mirror ? 48 * (mat.id + 1) : 0);
    const spatialGloss = traceGloss && !motion;
    const graph = (source as Surface).normalNode;
    const guideKey = mirror ? `:${mat.version}:${graph?.id}:${mat.normalMap?.id}:${mat.bumpMap?.id}` : "";
    const key = delta || map || spatialGloss || mirror
      ? variant+":"+(delta?.id ?? "")+":"+(map?.id ?? "")+":"+Number(spatialGloss)+guideKey : variant;
    let entry = this.entries.get(key);
    if (!entry) {
      const normal = new THREE.MeshBasicNodeMaterial({ side: mat.side, fog: false, toneMapped: false });
      Object.assign(normal, { flatShading: flat });
      const group = grouped ? mat : undefined;
      const width = uniform(1).onObjectUpdate(({ object }) => {
        return guideRoughness(group ?? (object as THREE.Mesh).material as THREE.Material);
      });
      const n = flat ? normalWorldGeometry : negateOnBackSide(normalWorldGeometry);
      const rough = map ? texture(map).g.mul(width).clamp(0.045, 1) : undefined;
      // A temporal pass already has the material's metalness in its motion
      // row. Without motion, pack the same octahedral normal to free one
      // channel. Keep the original attachment layout for ordinary passes.
      const metal = spatialGloss && uniform(0).onObjectUpdate(({object}) => {
        const m = group ?? (object as THREE.Mesh).material as THREE.MeshStandardMaterial;
        return m.metalness ?? 0;
      });
      const data = motion ? motion.pack(n, group, rough)
        : metal ? vec4(packNormal(n),metal,rough ?? width) : vec4(n, rough ?? width);
      if (cutout || attachments) normal.outputNode = data;
      else normal.fragmentNode = data;
      const extra: Record<string, THREE.Node> = {};
      if (delta) extra.vertexDelta = vec4(delta, 1);
      if (mirror) {
        // Evaluate implicit texture and scale references against the original
        // material. A normalNode returns a view-space normal in Three.js.
        Object.assign(normal, {
          normalMap: mat.normalMap, normalScale: mat.normalScale, normalMapType: mat.normalMapType,
          bumpMap: mat.bumpMap, bumpScale: mat.bumpScale,
        });
        const bound = context(graph ?? materialNormal, { material: source });
        const view = vec3(sourceGraph(source, subBuild(bound, "NORMAL", "vec3")) as THREE.Node<"vec3">);
        const world = view.transformNormalByInverseViewMatrix(cameraViewMatrix);
        extra.reflectionNormal = vec4(packNormal(world), 0, 0);
      }
      if (delta || mirror) normal.mrtNode = mrt(extra);
      this.entries.set(key, entry = { frame: this.frame, material: normal, extra: normal.mrtNode });
    }
    entry.frame = this.frame;
    const normal = entry.material;
    if ((entry.origin ?? null) !== origin) {
      entry.origin = origin;
      const shadow = origin ? mrt({
        shadowDelta: vec4(vec3(sourceGraph(source, origin) as THREE.Node<"vec3">).sub(positionWorld), 1),
      }) : null;
      normal.mrtNode = shadow && entry.extra ? shadow.merge(entry.extra) : entry.extra ?? shadow;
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
      for (const slot of ["alphaTestNode","maskNode","colorNode","opacityNode"] as const) {
        // A custom fragment replaces the entire diffuse flow. Evaluate
        // just that graph in the override so its control flow still runs.
        const graph = source as Surface;
        const value = graph.fragmentNode && discards ? (slot === "colorNode" ? graph.fragmentNode : null) : graph[slot];
        const node = sourceGraph(source,value ?? null);
        if (normal[slot] !== node) {
          Object.assign(normal,{[slot]:node});
          normal.needsUpdate = true;
        }
      }
      normal.alphaTest = mat.alphaTest;
      normal.opacity = mat.opacity;
    }
    return normal;
  }

  end() {
    for (const [key, entry] of this.entries) {
      if ((typeof key === "string" || key >= 48) && this.frame - entry.frame > 1) {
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
