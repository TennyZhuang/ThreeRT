// Three.js + TSL -> Native Rust GLES3 Forward Renderer Bridge.
// Intercepts WebGLRenderer / WebGPURenderer / PostProcessing directly so Three.js
// NEVER runs its heavy JS/WebGPU/WebGL2/ShadowMap/Bloom/PMREM backend on Adreno 610.

import { MiniCanvasElement, MiniImage, getViewport } from "./dom";

export interface LodProfile {
  staticThresholdTris: number;
  staticTargetRatio: number;
  staticMinTris: number;
  staticMaxTris: number;
  instancedThresholdTris: number;
  instancedMaxTris: number;
  skinnedThresholdTris: number;
  skinnedMaxTris: number;
  maxInstances: number;
  maxPoints: number;
}

export const DEFAULT_LOD: LodProfile = {
  // Candy & normal scenes: preserve 100% crisp geometry up to 6K tris!
  staticThresholdTris: 6000,
  staticTargetRatio: 0.55,
  staticMinTris: 1200,
  staticMaxTris: 5000,
  instancedThresholdTris: 250,
  instancedMaxTris: 350,
  skinnedThresholdTris: 6000,
  skinnedMaxTris: 10000,
  maxInstances: 450,
  maxPoints: 1200,
};

export const DERBY_LOD: LodProfile = {
  // Watertight QEM edge-collapse (meshoptimizer): 100% solid cars, grandstands & light towers @ 60fps!
  staticThresholdTris: 4000,
  staticTargetRatio: 0.45,
  staticMinTris: 1600,
  staticMaxTris: 5000,
  instancedThresholdTris: 400,
  instancedMaxTris: 450,
  skinnedThresholdTris: 12000,
  skinnedMaxTris: 12000,
  maxInstances: 800,
  maxPoints: 600,
};

export const SNOWBALL_LOD: LodProfile = {
  // Watertight QEM edge-collapse (meshoptimizer): 100% solid Santa, Reindeer, Elf & winter village @ 60fps!
  staticThresholdTris: 2200,
  staticTargetRatio: 0.35,
  staticMinTris: 900,
  staticMaxTris: 2200,
  instancedThresholdTris: 300,
  instancedMaxTris: 320,
  skinnedThresholdTris: 4800,
  skinnedMaxTris: 4200,
  maxInstances: 480,
  maxPoints: 400,
};

export const ENT_LOD: LodProfile = {
  // Smooth, crisp surgical anatomy (~75K tris merged into 4 static batches -> locked 60fps!)
  staticThresholdTris: 200,
  staticTargetRatio: 0.044,
  staticMinTris: 70,
  staticMaxTris: 340,
  instancedThresholdTris: 80,
  instancedMaxTris: 120,
  skinnedThresholdTris: 14000,
  skinnedMaxTris: 10000,
  maxInstances: 400,
  maxPoints: 300,
};

export const BULL_LOD: LodProfile = {
  // Full-detail rigged Bull & Rider + watertight QEM arena bleachers/fences/trees -> locked 60fps!
  staticThresholdTris: 3500,
  staticTargetRatio: 0.35,
  staticMinTris: 1200,
  staticMaxTris: 3500,
  instancedThresholdTris: 600,
  instancedMaxTris: 600,
  skinnedThresholdTris: 36000,
  skinnedMaxTris: 24000,
  maxInstances: 1000,
  maxPoints: 1000,
};

let activeLod: LodProfile = DEFAULT_LOD;
export function setActiveLodProfile(p: LodProfile) {
  activeLod = p;
}

// ---------------------------------------------------------------------------
// Retained Resource Maps
// ---------------------------------------------------------------------------
let nextGeomId = 1;
let nextTexId = 1;
let nextMatId = 1;

const geomIds = new WeakMap<object, { id: number; version: number; uploaded: boolean; mode: number; lastUploadFrame: number }>();
const texIds = new WeakMap<object, { id: number; version: number; uploaded: boolean }>();
const matIds = new WeakMap<object, { id: number; lastSyncFrame: number; hasDynamicUniforms: boolean }>();

let spriteQuadGeomId = 0;
let frameCounter = 0;

export function resetRendererCache() {
  spriteQuadGeomId = 0;
  frameCounter = 0;
  if (activeRenderer) activeRenderer.invalidateStaticCache();
  __native.clearScene();
}

export function invalidateSceneCache() {
  if (activeRenderer) activeRenderer.invalidateStaticCache();
}

function ensureSpriteQuad(): number {
  if (spriteQuadGeomId !== 0) return spriteQuadGeomId;
  spriteQuadGeomId = nextGeomId++;
  const pos = new Float32Array([
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.5,  0.5, 0,
    -0.5,  0.5, 0,
  ]);
  const norm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const idx = new Uint32Array([0, 1, 2, 0, 2, 3]);
  __native.uploadGeometry(spriteQuadGeomId, pos, norm, uv, null, 3, null, null, idx, 0, 0);
  return spriteQuadGeomId;
}

// ---------------------------------------------------------------------------
// TypedArray Attribute Conversion Helpers
// ---------------------------------------------------------------------------
function toFloat32Attr(attr: any, maxVerts?: number): Float32Array | null {
  if (!attr || !attr.array) return null;
  const itemSize = attr.itemSize || 3;
  const count = Math.min(attr.count || 0, maxVerts ?? 1e9);
  if (count <= 0) return null;
  const total = count * itemSize;

  // Handle InterleavedBufferAttribute cleanly
  if (attr.isInterleavedBufferAttribute && attr.data?.array) {
    const out = new Float32Array(total);
    const src = attr.data.array;
    const stride = attr.data.stride || itemSize;
    const off = attr.offset || 0;
    const normDiv = attr.normalized ? normFactor(src) : 1;
    for (let i = 0; i < count; i++) {
      const base = i * stride + off;
      for (let k = 0; k < itemSize; k++) {
        out[i * itemSize + k] = src[base + k] / normDiv;
      }
    }
    return out;
  }

  const arr = attr.array;
  if (arr instanceof Float32Array && !attr.normalized && arr.length >= total) {
    return arr.length === total ? arr : arr.subarray(0, total);
  }
  const out = new Float32Array(total);
  const normDiv = attr.normalized ? normFactor(arr) : 1;
  const len = Math.min(total, arr.length);
  for (let i = 0; i < len; i++) {
    out[i] = arr[i] / normDiv;
  }
  return out;
}

function normFactor(arr: any): number {
  if (arr instanceof Uint8Array || arr instanceof Uint8ClampedArray) return 255;
  if (arr instanceof Int8Array) return 127;
  if (arr instanceof Uint16Array) return 65535;
  if (arr instanceof Int16Array) return 32767;
  return 1;
}

function toUint32Index(idxAttr: any): Uint32Array | null {
  if (!idxAttr || !idxAttr.array) return null;
  const arr = idxAttr.array;
  if (arr instanceof Uint32Array) return arr;
  const out = new Uint32Array(idxAttr.count || arr.length);
  for (let i = 0; i < out.length; i++) out[i] = arr[i];
  return out;
}

// ---------------------------------------------------------------------------
// Geometry Sync (with automatic Rust LOD simplification!)
// ---------------------------------------------------------------------------
function syncGeometry(geom: any, modeCode: number, isSkinned: boolean, isInstanced = false): number {
  if (!geom) return 0;
  const attrs = geom.attributes;
  if (!attrs) return 0;
  const posAttr = attrs.position;
  if (!posAttr) return 0;
  const ver = (posAttr.version || 0) + ((geom.index?.version || 0) << 12) + ((attrs.color?.version || 0) << 20) + ((attrs.coatColour ? 1 : 0) << 26);
  // Fast-path direct property cache (avoids WeakMap hashing 800x/frame!)
  if (geom.__rtId && geom.__rtMode === modeCode) {
    if (geom.__rtVer === ver) return geom.__rtId;
    // Never re-run expensive Rust LOD clustering on dynamic vertex dents (e.g. Derby car damage)
    if (modeCode === 0 && geom.__rtWasSimplified) {
      return geom.__rtId;
    }
  }
  const id = geom.__rtId || (geom.__rtId = nextGeomId++);

  const maxV = modeCode === 1 ? activeLod.maxPoints : undefined;
  const pos = toFloat32Attr(posAttr, maxV);
  if (!pos || pos.length < 3) return 0;

  const norm = modeCode === 0 ? toFloat32Attr(geom.attributes.normal, maxV) : null;
  const uv = modeCode === 0 ? toFloat32Attr(geom.attributes.uv, maxV) : null;
  const colAttr = geom.attributes.color || geom.attributes.tint || geom.attributes.coatColour;
  const col = toFloat32Attr(colAttr, maxV);
  const colSize = colAttr?.itemSize || 3;
  const skinIdx = isSkinned ? toFloat32Attr(geom.attributes.skinIndex) : null;
  const skinWt = isSkinned ? toFloat32Attr(geom.attributes.skinWeight) : null;
  const idx = modeCode === 0 ? toUint32Index(geom.index) : null;

  let targetTris = 0;
  if (modeCode === 0) {
    const triCount = idx ? (idx.length / 3) | 0 : (pos.length / 9) | 0;
    if (isInstanced) {
      if (triCount > activeLod.instancedThresholdTris) {
        targetTris = Math.min(activeLod.instancedMaxTris, Math.max(40, Math.round(triCount * 0.2)));
      }
    } else if (isSkinned && skinIdx && skinWt) {
      if (triCount > activeLod.skinnedThresholdTris) {
        targetTris = Math.min(activeLod.skinnedMaxTris, Math.max(1200, Math.round(triCount * 0.16)));
      }
    } else if (triCount > activeLod.staticThresholdTris) {
      targetTris = Math.min(
        activeLod.staticMaxTris,
        Math.max(activeLod.staticMinTris, Math.round(triCount * activeLod.staticTargetRatio)),
      );
    }
  }

  __native.uploadGeometry(id, pos, norm, uv, col, colSize, skinIdx, skinWt, idx, modeCode, targetTris);
  geom.__rtVer = ver;
  geom.__rtMode = modeCode;
  geom.__rtWasSimplified = targetTris > 0;
  geom.__rtUpFrame = frameCounter;
  return id;
}

// ---------------------------------------------------------------------------
// Texture Sync (Image, ImageBitmap, CanvasTexture, DataTexture)
// ---------------------------------------------------------------------------
function syncTexture(tex: any): number {
  if (!tex || typeof tex !== "object") return 0;
  // Skip RenderTarget textures (no CPU pixels, we skip offscreen RT passes)
  if (tex.isRenderTargetTexture || tex.isDepthTexture || tex.isCubeTexture) return 0;

  let rec = texIds.get(tex);
  const ver = tex.version || 0;
  if (rec && rec.uploaded && rec.version === ver && !tex.isCanvasTexture) {
    return rec.id;
  }

  const img = tex.image || tex.source?.data;
  if (!img) return rec?.uploaded ? rec.id : 0;

  let w = 0;
  let h = 0;
  let rgba: Uint8Array | null = null;

  if (img instanceof MiniImage) {
    if (!img.complete || !img._rgba) return 0;
    w = img.width;
    h = img.height;
    rgba = img._rgba;
  } else if (img instanceof MiniCanvasElement) {
    if (rec && rec.uploaded && rec.version === ver && !img._ctx2d?._dirty) return rec.id;
    const r = img._ctx2d?._rasterize();
    if (!r) return rec?.uploaded ? rec.id : 0;
    w = r.w;
    h = r.h;
    rgba = r.rgba;
  } else if (img._rgba instanceof Uint8Array && img.width > 0 && img.height > 0) {
    w = img.width;
    h = img.height;
    rgba = img._rgba;
  } else if (img.data && img.width > 0 && img.height > 0) {
    // DataTexture
    w = img.width | 0;
    h = img.height | 0;
    const src = img.data;
    const pixels = w * h;
    if (src instanceof Uint8Array && src.length === pixels * 4) {
      rgba = src;
    } else if (src instanceof Uint8ClampedArray && src.length === pixels * 4) {
      rgba = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    } else if (src.length === pixels * 4) {
      rgba = new Uint8Array(pixels * 4);
      const isF = src instanceof Float32Array;
      for (let i = 0; i < pixels * 4; i++) {
        rgba[i] = isF ? Math.max(0, Math.min(255, Math.round(src[i] * 255))) : (src[i] & 255);
      }
    } else if (src.length === pixels * 3) {
      rgba = new Uint8Array(pixels * 4);
      const isF = src instanceof Float32Array;
      for (let i = 0; i < pixels; i++) {
        rgba[i * 4] = isF ? Math.min(255, Math.round(src[i * 3] * 255)) : src[i * 3];
        rgba[i * 4 + 1] = isF ? Math.min(255, Math.round(src[i * 3 + 1] * 255)) : src[i * 3 + 1];
        rgba[i * 4 + 2] = isF ? Math.min(255, Math.round(src[i * 3 + 2] * 255)) : src[i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
    } else if (src.length === pixels) {
      rgba = new Uint8Array(pixels * 4);
      const isF = src instanceof Float32Array;
      for (let i = 0; i < pixels; i++) {
        const v = isF ? Math.min(255, Math.round(src[i] * 255)) : src[i];
        rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255;
      }
    }
  }

  if (!rgba || w <= 0 || h <= 0) return rec?.uploaded ? rec.id : 0;

  if (!rec) {
    rec = { id: nextTexId++, version: -1, uploaded: false };
    texIds.set(tex, rec);
  }
  const repS = tex.wrapS === 1000 || tex.wrapS === 1002; // RepeatWrapping / MirroredRepeat
  const repT = tex.wrapT === 1000 || tex.wrapT === 1002;
  __native.uploadTexture(rec.id, w, h, rgba, repS, repT);
  rec.version = ver;
  rec.uploaded = true;
  return rec.id;
}

// ---------------------------------------------------------------------------
// Material + TSL NodeMaterial AST Compatibility Extractor
// ---------------------------------------------------------------------------
const matF32 = new Float32Array(20);
const matI32 = new Int32Array(8);

interface TslExtracted {
  tex: any | null;
  color: [number, number, number] | null;
  emissive: [number, number, number] | null;
  hasWind: boolean;
  hasWorldUv: boolean;
  dynamic: boolean;
}

const TSL_SKIP_KEYS = new Set([
  "parent", "scene", "renderer", "geometry", "skeleton", "material", "object",
  "camera", "context", "builder", "cache", "global", "uuid", "type", "nodeType",
  "isNode", "isUniformNode", "isTextureNode", "image", "source", "mipmaps",
]);

function inspectTslNode(root: any, depth = 0, seen = new Set<any>()): TslExtracted {
  const out: TslExtracted = { tex: null, color: null, emissive: null, hasWind: false, hasWorldUv: false, dynamic: false };
  if (!root || typeof root !== "object" || depth > 14 || seen.has(root)) return out;
  seen.add(root);

  if (root.isTexture) {
    // Skip linear DataTextures (procedural fur height/slope/LUT maps) so they never replace sRGB albedo!
    if (!root.isDataTexture || root.colorSpace === "srgb") out.tex = root;
    return out;
  }
  if (root.isTextureNode && root.value?.isTexture) {
    if (!root.value.isDataTexture || root.value.colorSpace === "srgb") out.tex = root.value;
    // Also inspect uvNode to detect world-space XZ tiling (e.g. 8 Seconds ground!)
    if (root.uvNode) {
      const sub = inspectTslNode(root.uvNode, depth + 1, seen);
      if (sub.hasWorldUv) out.hasWorldUv = true;
    }
    return out;
  }
  if (root.value?.isTexture) {
    if (!root.value.isDataTexture || root.value.colorSpace === "srgb") out.tex = root.value;
    return out;
  }
  if (root.isPositionNode || root.scope === "world" || root.type === "PositionNode") {
    out.hasWorldUv = true;
  }
  if (root.isUniformNode) {
    out.dynamic = true;
    const v = root.value;
    if (v?.isColor) out.color = [v.r, v.g, v.b];
    else if (v?.isVector3) out.color = [v.x, v.y, v.z];
  } else if (root.value?.isColor) {
    out.color = [root.value.r, root.value.g, root.value.b];
  } else if (root.value?.isVector3) {
    out.color = [root.value.x, root.value.y, root.value.z];
  }

  // Walk ALL own object keys of TSL AST nodes (handles OperatorNode, Fn, SplitNode, ConvertNode, Mix, etc.)
  const keys = Object.keys(root);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (TSL_SKIP_KEYS.has(k) || k.startsWith("__rt")) continue;
    const ch = root[k];
    if (!ch || typeof ch !== "object") continue;
    if (ArrayBuffer.isView(ch)) continue;
    if (Array.isArray(ch)) {
      for (let j = 0; j < ch.length && j < 16; j++) {
        const sub = inspectTslNode(ch[j], depth + 1, seen);
        if (!out.tex && sub.tex) out.tex = sub.tex;
        if (!out.color && sub.color) out.color = sub.color;
        if (sub.hasWorldUv) out.hasWorldUv = true;
        if (sub.dynamic) out.dynamic = true;
      }
    } else {
      const sub = inspectTslNode(ch, depth + 1, seen);
      if (!out.tex && sub.tex) out.tex = sub.tex;
      if (!out.color && sub.color) out.color = sub.color;
      if (sub.hasWorldUv) out.hasWorldUv = true;
      if (sub.dynamic) out.dynamic = true;
    }
  }
  return out;
}

function syncMaterial(mat: any, isSprite = false, hasCoatColor = false): number {
  if (!mat || typeof mat !== "object") return 0;
  // Ultra-fast direct property cache (re-checks immediately when an async texture finishes decoding!)
  if (mat.__rtMid && !mat.needsUpdate && !mat.__rtTexPending) {
    const gap = mat.__rtDyn ? 6 : 120;
    if (frameCounter - (mat.__rtFrame || 0) < gap) return mat.__rtMid;
  }
  const mid = mat.__rtMid || (mat.__rtMid = nextMatId++);

  // Base color
  let r = 1, g = 1, b = 1;
  let a = mat.opacity !== undefined ? Number(mat.opacity) : 1.0;
  if (mat.color && typeof mat.color.r === "number") {
    r = mat.color.r;
    g = mat.color.g;
    b = mat.color.b;
  }

  // Emissive
  let er = 0, eg = 0, eb = 0;
  let ei = mat.emissiveIntensity !== undefined ? Number(mat.emissiveIntensity) : 1.0;
  if (mat.emissive && typeof mat.emissive.r === "number") {
    er = mat.emissive.r;
    eg = mat.emissive.g;
    eb = mat.emissive.b;
  }

  let tex = mat.map || mat.emissiveMap || null;
  let windAmp = 0;
  let glaze = 0;
  let dynamic = false;
  let hasWorldUv = false;

  // TSL NodeMaterial extraction!
  if (mat.colorNode) {
    const ext = inspectTslNode(mat.colorNode);
    if (!tex && ext.tex) tex = ext.tex;
    if (ext.hasWorldUv) hasWorldUv = true;
    if (ext.color && !tex && r === 1 && g === 1 && b === 1) {
      r = ext.color[0]; g = ext.color[1]; b = ext.color[2];
    }
    if (ext.dynamic) dynamic = true;
  }
  if (mat.opacityNode) {
    const ext = inspectTslNode(mat.opacityNode);
    if (!tex && ext.tex) tex = ext.tex;
    if (ext.dynamic) dynamic = true;
  }
  if (mat.emissiveNode) {
    const ext = inspectTslNode(mat.emissiveNode);
    if (ext.color) {
      er = ext.color[0]; eg = ext.color[1]; eb = ext.color[2]; ei = 1.0;
    }
    if (ext.dynamic) dynamic = true;
  }
  if (mat.positionNode) {
    // Foliage/grass sway uses positionNode; lightweight vertex sway!
    windAmp = mat.alphaTest > 0.1 ? 0.05 : 0.0;
  }

  // ShaderMaterial / Candy onBeforeCompile uniforms support
  if (mat.uniforms) {
    dynamic = true;
    const u = mat.uniforms;
    if (!tex && u.map?.value?.isTexture) tex = u.map.value;
    if (!tex && u.skinMap?.value?.isTexture) tex = u.skinMap.value;
    if (u.color?.value?.isColor) { r = u.color.value.r; g = u.color.value.g; b = u.color.value.b; }
    if (u.layerColor?.value?.isColor && u.layerCover?.value > 0.02) {
      const t = Math.min(1, Number(u.layerCover.value) || 0);
      const lc = u.layerColor.value;
      r = r * (1 - t) + lc.r * t;
      g = g * (1 - t) + lc.g * t;
      b = b * (1 - t) + lc.b * t;
    }
    if (u.glaze?.value) glaze = Math.min(1, Number(u.glaze.value) || 0);
  }
  if (mat.clearcoat > 0) glaze = Math.max(glaze, mat.clearcoat);

  // If material has onBeforeCompile (e.g. Candy glaze), invoke once with dummy shader obj to capture live uniform refs!
  if (typeof mat.onBeforeCompile === "function" && !mat._threertHookedOBC) {
    mat._threertHookedOBC = true;
    try {
      const dummy = { uniforms: {} as Record<string, any>, vertexShader: "#include <common>\n#include <begin_vertex>", fragmentShader: "#include <common>\n#include <dithering_fragment>" };
      mat.onBeforeCompile(dummy);
      if (Object.keys(dummy.uniforms).length > 0) {
        mat.uniforms = Object.assign(mat.uniforms || {}, dummy.uniforms);
        dynamic = true;
      }
    } catch {}
  }

  const texId = tex ? syncTexture(tex) : 0;

  // UV transform from texture (auto-tile world-space TSL ground textures!)
  let offX = 0, offY = 0, repX = 1, repY = 1;
  if (tex) {
    if (tex.offset) { offX = tex.offset.x || 0; offY = tex.offset.y || 0; }
    if (tex.repeat) { repX = tex.repeat.x ?? 1; repY = tex.repeat.y ?? 1; }
    if (
      !mat.map &&
      mat.colorNode &&
      repX === 1 &&
      repY === 1 &&
      (tex.wrapS === 1000 || tex.wrapS === 1002 || hasWorldUv)
    ) {
      repX = 32;
      repY = 32;
    }
    // Warm golden-earth tint for 8 Seconds farm_soil_diff (raw soil has 0.26 mean luminance; TSL multiplies by [2.9,2.2,1.7])
    const srcUrl = String(tex.image?._src || tex.source?.data?._src || "");
    if (srcUrl.includes("farm_soil")) {
      r = Math.min(2.0, r * 1.85);
      g = Math.min(1.7, g * 1.55);
      b = Math.min(1.4, b * 1.25);
    }
    // Handle Three.js flipY default (Three.js flipY=true for web images, GLTF sets flipY=false)
    if (tex.flipY === true) {
      offY = 1 - offY;
      repY = -repY;
    }
  }

  const isBasic = !!(
    mat.isMeshBasicMaterial ||
    mat.isMeshBasicNodeMaterial ||
    mat.isSpriteMaterial ||
    mat.isSpriteNodeMaterial ||
    mat.isPointsMaterial ||
    mat.isLineBasicMaterial ||
    mat.isShaderMaterial ||
    mat.lights === false ||
    isSprite
  );

  // Blending: Three.js 1=Normal, 2=Additive, 4=Multiply
  const blending = mat.blending === 2 ? 1 : mat.blending === 4 ? 2 : 0;
  // Side: Three.js 0=FrontSide, 1=BackSide, 2=DoubleSide
  const side = mat.side === 1 ? 1 : mat.side === 2 ? 2 : 0;
  const transparent = !!(mat.transparent || a < 0.99 || blending !== 0);

  matF32[0] = r; matF32[1] = g; matF32[2] = b; matF32[3] = a;
  matF32[4] = er; matF32[5] = eg; matF32[6] = eb; matF32[7] = ei;
  matF32[8] = mat.alphaTest || 0;
  matF32[9] = mat.roughness !== undefined ? mat.roughness : 0.65;
  matF32[10] = mat.metalness !== undefined ? mat.metalness : 0.0;
  matF32[11] = glaze;
  matF32[12] = offX; matF32[13] = offY; matF32[14] = repX; matF32[15] = repY;
  matF32[16] = mat.size !== undefined ? mat.size * 3.5 : 6;
  matF32[17] = windAmp;
  matF32[18] = mat.polygonOffset ? (mat.polygonOffsetFactor || -1) : 0;
  matF32[19] = 0;

  matI32[0] = texId;
  matI32[1] = isBasic ? 1 : 0;
  matI32[2] = (mat.vertexColors || (hasCoatColor && !texId)) ? 1 : 0;
  matI32[3] = transparent ? 1 : 0;
  matI32[4] = blending;
  matI32[5] = side;
  matI32[6] = mat.depthWrite === false ? 0 : 1;
  matI32[7] = mat.depthTest === false ? 0 : 1;

  __native.upsertMaterial(mid, matF32, matI32);
  mat.__rtFrame = frameCounter;
  mat.__rtDyn = dynamic || !!tex?.isCanvasTexture;
  mat.__rtTexPending = !!(tex && texId === 0);
  if (mat.needsUpdate) mat.needsUpdate = false;
  return mid;
}

// ---------------------------------------------------------------------------
// Per-frame Zero-GC Packing Buffers
// ---------------------------------------------------------------------------
const MAX_DRAWS = 2048;
const vpBuf = new Float32Array(16);
const lightBuf = new Float32Array(28);
const drawInts = new Int32Array(MAX_DRAWS * 8);
const drawFloats = new Float32Array(MAX_DRAWS * 18);
let instBuf = new Float32Array(2048 * 20);
let boneBuf = new Float32Array(512 * 16);

function ensureInstCap(neededFloats: number) {
  if (neededFloats > instBuf.length) {
    const next = new Float32Array(Math.max(neededFloats, instBuf.length * 2));
    next.set(instBuf);
    instBuf = next;
  }
}

function ensureBoneCap(neededFloats: number) {
  if (neededFloats > boneBuf.length) {
    const next = new Float32Array(Math.max(neededFloats, boneBuf.length * 2));
    next.set(boneBuf);
    boneBuf = next;
  }
}

const IDENTITY_MAT4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const tmpSkinModel = new Float32Array(16);

function mulMat4(out: Float32Array, a: ArrayLike<number>, b: ArrayLike<number>) {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
    out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function mulMat4Off(
  out: Float32Array,
  oo: number,
  a: ArrayLike<number>,
  ao: number,
  b: ArrayLike<number>,
  bo: number,
) {
  const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2], a3 = a[ao + 3];
  const a4 = a[ao + 4], a5 = a[ao + 5], a6 = a[ao + 6], a7 = a[ao + 7];
  const a8 = a[ao + 8], a9 = a[ao + 9], a10 = a[ao + 10], a11 = a[ao + 11];
  const a12 = a[ao + 12], a13 = a[ao + 13], a14 = a[ao + 14], a15 = a[ao + 15];
  for (let col = 0; col < 4; col++) {
    const c = bo + col * 4;
    const b0 = b[c], b1 = b[c + 1], b2 = b[c + 2], b3 = b[c + 3];
    const d = oo + col * 4;
    out[d]     = a0 * b0 + a4 * b1 + a8  * b2 + a12 * b3;
    out[d + 1] = a1 * b0 + a5 * b1 + a9  * b2 + a13 * b3;
    out[d + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[d + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
}

// ---------------------------------------------------------------------------
// NativeThreeRenderer (Drop-in replacement for WebGLRenderer & WebGPURenderer!)
// ---------------------------------------------------------------------------
export let activeRenderer: NativeThreeRenderer | null = null;

export class NativeThreeRenderer {
  domElement: MiniCanvasElement;
  isWebGLRenderer = true;
  isWebGPURenderer = true;
  coordinateSystem = 2000; // WebGLCoordinateSystem
  autoClear = true;
  autoClearColor = true;
  autoClearDepth = true;
  autoClearStencil = true;
  toneMapping = 4;
  toneMappingExposure = 1.0;
  outputColorSpace = "srgb";
  sortObjects = true;
  shadowMap = { enabled: false, type: 1, autoUpdate: false, needsUpdate: false };
  xr = { enabled: false, isPresenting: false, setAnimationLoop: (cb: any) => this.setAnimationLoop(cb), addEventListener() {}, removeEventListener() {} };
  info = {
    autoReset: true,
    render: { frame: 0, calls: 0, triangles: 0, points: 0, lines: 0 },
    memory: { geometries: 0, textures: 0 },
    programs: [],
    reset() { this.render.calls = 0; this.render.triangles = 0; },
  };
  capabilities = {
    isWebGL2: true,
    maxTextures: 16,
    maxTextureSize: 512,
    maxAnisotropy: 1,
    getMaxAnisotropy: () => 1,
    precision: "mediump",
  };
  extensions = { get: () => null, has: () => false };
  backend = { isWebGPUBackend: true, coordinateSystem: 2000 };
  library = { addLight() {}, addMaterial() {}, addToneMappingFunction() {}, addClass() {} };
  state = {
    buffers: {
      color: { setMask() {}, setLocked() {}, setClear() {}, reset() {} },
      depth: { setTest() {}, setMask() {}, setFunc() {}, setLocked() {}, setClear() {}, getReversed() { return false; }, setReversed() {}, reset() {} },
      stencil: { setTest() {}, setMask() {}, setFunc() {}, setOp() {}, setLocked() {}, setClear() {}, reset() {} },
    },
    setMaterial() {},
    reset() {},
  };

  private _renderTarget: any = null;
  private _clearColor = [0.08, 0.11, 0.16, 1.0];
  private _animLoop: ((time: number) => void) | null = null;
  private _rafId = 0;
  private _width = 1280;
  private _height = 720;
  _lastScene: any = null;
  _lastCamera: any = null;
  private _cachedDrawCount = 0;
  private _cachedInstCursor = 0;
  private _cachedBoneCursor = 0;
  private _cachedSceneRef: any = null;
  private _lastFullWalkFrame = -100;

  constructor(opts: any = {}) {
    this.domElement = opts.canvas instanceof MiniCanvasElement ? opts.canvas : new MiniCanvasElement();
    this.domElement._is3dSurface = true;
    const [vw, vh] = getViewport();
    this._width = vw;
    this._height = vh;
    this.domElement.width = vw;
    this.domElement.height = vh;
    this.domElement.clientWidth = vw;
    this.domElement.clientHeight = vh;
    activeRenderer = this;
  }

  invalidateStaticCache() {
    this._lastFullWalkFrame = -1000;
  }

  async init() { return this; }
  hasInitialized() { return true; }
  async compileAsync(scene?: any, camera?: any) {
    if (scene) this._lastScene = scene;
    if (camera) this._lastCamera = camera;
  }
  compile(scene?: any, camera?: any) {
    if (scene) this._lastScene = scene;
    if (camera) this._lastCamera = camera;
  }
  initTexture(tex: any) { syncTexture(tex); }
  setPixelRatio(_r: number) {}
  getPixelRatio() { return 1; }
  setSize(w: number, h: number) {
    this._width = Math.max(1, w | 0);
    this._height = Math.max(1, h | 0);
    this.domElement.width = this._width;
    this.domElement.height = this._height;
    this.domElement.clientWidth = this._width;
    this.domElement.clientHeight = this._height;
  }
  getSize(target: any) {
    if (target) { target.x = this._width; target.y = this._height; return target; }
    return { x: this._width, y: this._height, width: this._width, height: this._height };
  }
  getDrawingBufferSize(target: any) { return this.getSize(target); }
  setViewport() {}
  setScissor() {}
  setScissorTest() {}
  setClearColor(c: any, alpha = 1) {
    if (typeof c === "number") {
      this._clearColor[0] = ((c >> 16) & 255) / 255;
      this._clearColor[1] = ((c >> 8) & 255) / 255;
      this._clearColor[2] = (c & 255) / 255;
    } else if (c && typeof c.r === "number") {
      this._clearColor[0] = c.r;
      this._clearColor[1] = c.g;
      this._clearColor[2] = c.b;
    }
    this._clearColor[3] = alpha;
  }
  setClearAlpha(a: number) { this._clearColor[3] = a; }
  getClearColor(t?: any) { if (t) { t.r = this._clearColor[0]; t.g = this._clearColor[1]; t.b = this._clearColor[2]; } return t; }
  getClearAlpha() { return this._clearColor[3]; }
  setRenderTarget(rt: any) { this._renderTarget = rt || null; }
  getRenderTarget() { return this._renderTarget; }
  getActiveCubeFace() { return 0; }
  getActiveMipmapLevel() { return 0; }
  getMRT() { return null; }
  setMRT() {}
  getOutputRenderTarget() { return null; }
  setOutputRenderTarget() {}
  getViewport(t?: any) { if (t?.set) t.set(0, 0, this._width, this._height); return t; }
  getScissor(t?: any) { if (t?.set) t.set(0, 0, this._width, this._height); return t; }
  getScissorTest() { return false; }
  setOpaqueSort() {}
  setTransparentSort() {}
  setDrawingBufferSize(w: number, h: number) { this.setSize(w, h); }
  clear() {}
  clearDepth() {}
  readRenderTargetPixels(_rt: any, _x: number, _y: number, _w: number, _h: number, buf: Uint8Array) {
    if (buf) buf.fill(128);
  }
  async readRenderTargetPixelsAsync(_rt: any, _x: number, _y: number, w: number, h: number) {
    return new Uint8Array(Math.max(4, (w | 0) * (h | 0) * 4)).fill(128);
  }
  getContext() { return null; }
  dispose() {
    this.setAnimationLoop(null);
  }

  setAnimationLoop(cb: ((t: number) => void) | null) {
    this._animLoop = cb;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (cb) {
      const step = (ts: number) => {
        if (!this._animLoop) return;
        this._rafId = requestAnimationFrame(step);
        this._animLoop(ts);
      };
      this._rafId = requestAnimationFrame(step);
    }
  }

  async renderAsync(scene: any, camera: any) {
    this.render(scene, camera);
  }

  render(scene: any, camera: any) {
    // Skip offscreen RenderTarget passes (PMREM, shadows, bloom, GI probes)!
    if (this._renderTarget !== null) return;
    if (!scene || !camera) return;

    frameCounter++;

    if (camera.parent === null && camera.matrixWorldAutoUpdate !== false) camera.updateMatrixWorld?.();
    camera.matrixWorldInverse?.copy?.(camera.matrixWorld)?.invert?.();

    const proj = camera.projectionMatrix?.elements;
    const view = camera.matrixWorldInverse?.elements;
    const camM = camera.matrixWorld?.elements;
    if (!proj || !view) return;
    mulMat4(vpBuf, proj, view);

    const camX = camM ? camM[12] : 0;
    const camY = camM ? camM[13] : 0;
    const camZ = camM ? camM[14] : 0;

    // Static High-Draw-Count Fast Cache (e.g. ENT's 811-mesh static anatomy):
    // Pass drawCount = -1 so Rust reuses its cached static batches with zero FFI copy or hashing!
    // Invalidated immediately on button/key input so UI toggles stay 1-frame responsive.
    if (
      this._cachedSceneRef === scene &&
      this._cachedDrawCount > 240 &&
      this._cachedBoneCursor === 0 &&
      frameCounter - this._lastFullWalkFrame < 90
    ) {
      lightBuf[16] = camX; lightBuf[17] = camY; lightBuf[18] = camZ;
      __native.renderFrame(
        vpBuf,
        lightBuf,
        drawInts,
        drawFloats,
        -1,
        instBuf.subarray(0, 0),
        boneBuf.subarray(0, 0),
      );
      this.info.render.frame = frameCounter;
      this.info.render.calls = this._cachedDrawCount;
      return;
    }

    // Full scene graph walk
    if (scene.matrixWorldAutoUpdate !== false) scene.updateMatrixWorld?.();

    // Background clear color OR fullscreen background texture OR TSL backgroundNode sky!
    let cr = this._clearColor[0], cg = this._clearColor[1], cb = this._clearColor[2];
    let bgTexId = 0;
    const bg = scene.background;
    if (bg && typeof bg.r === "number") {
      cr = bg.r; cg = bg.g; cb = bg.b;
    } else if (bg && bg.isTexture) {
      bgTexId = syncTexture(bg);
    } else if (scene.backgroundNode) {
      const bgExt = inspectTslNode(scene.backgroundNode);
      if (bgExt.tex) bgTexId = syncTexture(bgExt.tex);
      else if (bgExt.color) { cr = bgExt.color[0]; cg = bgExt.color[1]; cb = bgExt.color[2]; }
      else { cr = 0.42; cg = 0.64; cb = 0.88; } // natural daylight sky fallback for procedural TSL sky
    }

    // Lighting accumulators (1 dominant directional + hemisphere ambient)
    let dirX = 0.45, dirY = 0.8, dirZ = 0.35;
    let dirR = 0.0, dirG = 0.0, dirB = 0.0;
    let dirBest = 0.0;
    let skyR = 0.18, skyG = 0.20, skyB = 0.24;
    let gndR = 0.12, gndG = 0.12, gndB = 0.14;
    let sawLight = false;

    let drawCount = 0;
    let instCursor = 0;
    let boneCursor = 0;

    // Iterative stack traversal (zero closure/recursion GC!)
    const stack: any[] = [scene];
    while (stack.length > 0) {
      const obj = stack.pop();
      if (!obj || !obj.visible) continue;

      const ch = obj.children;
      if (ch && ch.length > 0) {
        for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
      }

      // Lights
      if (obj.isLight) {
        sawLight = true;
        const c = obj.color || { r: 1, g: 1, b: 1 };
        const inten = Math.min(Number(obj.intensity ?? 1), 6.0);
        if (obj.isDirectionalLight) {
          const score = inten * (c.r + c.g + c.b);
          if (score >= dirBest) {
            dirBest = score;
            const wm = obj.matrixWorld?.elements;
            const tx = obj.target?.matrixWorld?.elements;
            const lx = (wm ? wm[12] : obj.position?.x || 1) - (tx ? tx[12] : 0);
            const ly = (wm ? wm[13] : obj.position?.y || 1) - (tx ? tx[13] : 0);
            const lz = (wm ? wm[14] : obj.position?.z || 1) - (tx ? tx[14] : 0);
            const ll = Math.hypot(lx, ly, lz) || 1;
            dirX = lx / ll; dirY = ly / ll; dirZ = lz / ll;
            dirR = Math.min(c.r * inten * 0.65, 1.25);
            dirG = Math.min(c.g * inten * 0.65, 1.25);
            dirB = Math.min(c.b * inten * 0.65, 1.25);
          }
        } else if (obj.isHemisphereLight) {
          const gc = obj.groundColor || c;
          skyR += c.r * inten * 0.45; skyG += c.g * inten * 0.45; skyB += c.b * inten * 0.45;
          gndR += gc.r * inten * 0.40; gndG += gc.g * inten * 0.40; gndB += gc.b * inten * 0.40;
        } else if (obj.isAmbientLight) {
          skyR += c.r * inten * 0.45; skyG += c.g * inten * 0.45; skyB += c.b * inten * 0.45;
          gndR += c.r * inten * 0.40; gndG += c.g * inten * 0.40; gndB += c.b * inten * 0.40;
        } else if (obj.isPointLight || obj.isSpotLight) {
          // Fold strongest point/spot softly into ambient + fallback directional
          skyR += c.r * inten * 0.08; skyG += c.g * inten * 0.08; skyB += c.b * inten * 0.08;
        }
        continue;
      }

      if (drawCount >= MAX_DRAWS) continue;

      // Skip 10 stacked TSL fur-shell layers (require custom WebGPU hair-strand cutout shader & cause z-fighting)
      if (obj.userData && obj.userData.coatLayer > 0) continue;
      // Replace procedural WebGPU SkyMesh box with crisp afternoon daylight sky clear color
      if (obj.isSky || obj.isSkyMesh) {
        if (!bgTexId) { cr = 0.44; cg = 0.69; cb = 0.92; }
        continue;
      }

      let kind = -1;
      let geomId = 0;
      let matObj = Array.isArray(obj.material)
        ? (obj.material.find((m: any) => m && m.visible !== false && (m.map || m.colorNode)) || obj.material[0])
        : obj.material;
      let instCount = 0;
      let instOff = 0;
      let boneCount = 0;
      let boneOff = 0;
      let noCull = obj.frustumCulled === false;
      let skinnedWorldMat: Float32Array | null = null;

      if (obj.isInstancedMesh) {
        const cnt = Math.min(obj.count | 0, activeLod.maxInstances);
        if (cnt <= 0 || !obj.geometry || !matObj || matObj.visible === false) continue;
        geomId = syncGeometry(obj.geometry, 0, false, true);
        if (!geomId) continue;
        kind = 1;
        instCount = cnt;
        instOff = instCursor;
        const imAttr = obj.instanceMatrix;
        const im = imAttr?.array;
        if (!im) continue;
        const icAttr = obj.instanceColor;
        const ic = icAttr?.array;
        const imVer = (imAttr.version || 0) + ((icAttr?.version || 0) << 14) + (cnt << 22);
        let packed: Float32Array = obj.__rtInstPacked;
        if (!packed || obj.__rtInstVer !== imVer || packed.length !== cnt * 20) {
          if (!packed || packed.length !== cnt * 20) {
            packed = new Float32Array(cnt * 20);
            obj.__rtInstPacked = packed;
          }
          for (let i = 0; i < cnt; i++) {
            const dst = i * 20;
            const src = i * 16;
            for (let k = 0; k < 16; k++) packed[dst + k] = im[src + k];
            if (ic && i * 3 + 2 < ic.length) {
              packed[dst + 16] = ic[i * 3];
              packed[dst + 17] = ic[i * 3 + 1];
              packed[dst + 18] = ic[i * 3 + 2];
              packed[dst + 19] = 1.0;
            } else {
              packed[dst + 16] = 1; packed[dst + 17] = 1; packed[dst + 18] = 1; packed[dst + 19] = 1;
            }
          }
          obj.__rtInstVer = imVer;
        }
        ensureInstCap(instCursor + cnt * 20);
        instBuf.set(packed, instCursor);
        instCursor += cnt * 20;
        noCull = true;
      } else if (obj.isSkinnedMesh) {
        if (!obj.geometry || !matObj || matObj.visible === false) continue;
        geomId = syncGeometry(obj.geometry, 0, true);
        if (!geomId) continue;
        kind = 2;
        if (obj.skeleton) {
          obj.skeleton.update?.();
          const bm = obj.skeleton.boneMatrices;
          if (bm && bm.length >= 16) {
            boneCount = Math.min((bm.length / 16) | 0, 128);
            boneOff = boneCursor;
            ensureBoneCap(boneCursor + boneCount * 16);
            // Exact Three.js skinning math:
            //   worldPos = (matrixWorld * bindMatrixInverse) * sum(w_k * (boneMatrix[k] * bindMatrix) * pos)
            // Note: skeleton.boneMatrices[k] is already in world space (bone.matrixWorld * boneInverses[k]),
            // so when bindMode === "attached", matrixWorld * bindMatrixInverse === Identity!
            const bindM = obj.bindMatrix?.elements;
            if (bindM) {
              for (let bi2 = 0; bi2 < boneCount; bi2++) {
                mulMat4Off(boneBuf, boneCursor + bi2 * 16, bm, bi2 * 16, bindM, 0);
              }
            } else {
              boneBuf.set(bm.subarray(0, boneCount * 16), boneCursor);
            }
            boneCursor += boneCount * 16;
            const bindInv = obj.bindMatrixInverse?.elements;
            const wmEl = obj.matrixWorld?.elements;
            if (obj.bindMode === "detached" && bindInv && wmEl) {
              mulMat4(tmpSkinModel, wmEl, bindInv);
              skinnedWorldMat = tmpSkinModel;
            } else {
              skinnedWorldMat = IDENTITY_MAT4;
            }
          }
        }
        noCull = true; // Skinned bounding spheres deform
      } else if (obj.isMesh) {
        if (!obj.geometry || !matObj || matObj.visible === false) continue;
        geomId = syncGeometry(obj.geometry, 0, false);
        if (!geomId) continue;
        kind = 0;
      } else if (obj.isPoints) {
        if (!obj.geometry || !matObj || matObj.visible === false) continue;
        geomId = syncGeometry(obj.geometry, 1, false);
        if (!geomId) continue;
        kind = 3;
        noCull = true;
      } else if (obj.isLine || obj.isLineSegments) {
        if (!obj.geometry || !matObj || matObj.visible === false) continue;
        const isSeg = !!obj.isLineSegments;
        geomId = syncGeometry(obj.geometry, isSeg ? 2 : 3, false);
        if (!geomId) continue;
        kind = isSeg ? 4 : 5;
      } else if (obj.isSprite) {
        if (!matObj || matObj.visible === false) continue;
        geomId = ensureSpriteQuad();
        kind = 0;
      } else {
        continue;
      }

      const matId = syncMaterial(matObj, !!obj.isSprite, !!(obj.geometry?.attributes?.coatColour));
      const wm = obj.matrixWorld?.elements;
      if (!wm) continue;

      const bi = drawCount * 8;
      const bf = drawCount * 18;
      drawInts[bi] = geomId;
      drawInts[bi + 1] = matId;
      drawInts[bi + 2] = kind;
      drawInts[bi + 3] = instCount;
      drawInts[bi + 4] = instOff;
      drawInts[bi + 5] = boneCount;
      drawInts[bi + 6] = boneOff;
      drawInts[bi + 7] = noCull ? 1 : 0;

      if (obj.isSprite && camM) {
        // Billboard matrix aligned to camera axes scaled by sprite scale
        const sx = Math.hypot(wm[0], wm[1], wm[2]) || 1;
        const sy = Math.hypot(wm[4], wm[5], wm[6]) || 1;
        drawFloats[bf] = camM[0] * sx; drawFloats[bf + 1] = camM[1] * sx; drawFloats[bf + 2] = camM[2] * sx; drawFloats[bf + 3] = 0;
        drawFloats[bf + 4] = camM[4] * sy; drawFloats[bf + 5] = camM[5] * sy; drawFloats[bf + 6] = camM[6] * sy; drawFloats[bf + 7] = 0;
        drawFloats[bf + 8] = camM[8];      drawFloats[bf + 9] = camM[9];      drawFloats[bf + 10] = camM[10];    drawFloats[bf + 11] = 0;
        drawFloats[bf + 12] = wm[12];      drawFloats[bf + 13] = wm[13];      drawFloats[bf + 14] = wm[14];      drawFloats[bf + 15] = 1;
      } else if (skinnedWorldMat) {
        drawFloats.set(skinnedWorldMat, bf);
      } else {
        drawFloats.set(wm, bf);
      }

      const dx = wm[12] - camX;
      const dy = wm[13] - camY;
      const dz = wm[14] - camZ;
      drawFloats[bf + 16] = dx * dx + dy * dy + dz * dz;
      drawFloats[bf + 17] = 0;
      drawCount++;
    }

    if (!sawLight || dirBest <= 0.01) {
      dirR = 0.9; dirG = 0.88; dirB = 0.84;
      skyR = Math.max(skyR, 0.35); skyG = Math.max(skyG, 0.38); skyB = Math.max(skyB, 0.42);
      gndR = Math.max(gndR, 0.22); gndG = Math.max(gndG, 0.22); gndB = Math.max(gndB, 0.24);
    }

    // Clamp ambient so scenes never wash out or turn pitch black
    skyR = Math.min(Math.max(skyR, 0.18), 0.65);
    skyG = Math.min(Math.max(skyG, 0.18), 0.65);
    skyB = Math.min(Math.max(skyB, 0.18), 0.65);
    gndR = Math.min(Math.max(gndR, 0.10), 0.50);
    gndG = Math.min(Math.max(gndG, 0.10), 0.50);
    gndB = Math.min(Math.max(gndB, 0.10), 0.50);

    // Fog
    let fogR = cr, fogG = cg, fogB = cb, fogNear = 50, fogFar = 300, fogDens = 0, fogMode = 0;
    if (scene.fog) {
      if (scene.fog.color) { fogR = scene.fog.color.r; fogG = scene.fog.color.g; fogB = scene.fog.color.b; }
      if (scene.fog.isFogExp2) {
        fogMode = 2;
        fogDens = scene.fog.density || 0.005;
      } else {
        fogMode = 1;
        fogNear = scene.fog.near ?? 20;
        fogFar = scene.fog.far ?? 200;
      }
    }

    lightBuf[0] = cr; lightBuf[1] = cg; lightBuf[2] = cb; lightBuf[3] = 1.0;
    lightBuf[4] = dirX; lightBuf[5] = dirY; lightBuf[6] = dirZ;
    lightBuf[7] = dirR; lightBuf[8] = dirG; lightBuf[9] = dirB;
    lightBuf[10] = skyR; lightBuf[11] = skyG; lightBuf[12] = skyB;
    lightBuf[13] = gndR; lightBuf[14] = gndG; lightBuf[15] = gndB;
    lightBuf[16] = camX; lightBuf[17] = camY; lightBuf[18] = camZ;
    lightBuf[19] = fogR; lightBuf[20] = fogG; lightBuf[21] = fogB;
    lightBuf[22] = fogNear; lightBuf[23] = fogFar; lightBuf[24] = fogDens; lightBuf[25] = fogMode;
    lightBuf[26] = bgTexId; lightBuf[27] = 0;

    this._cachedSceneRef = scene;
    this._cachedDrawCount = drawCount;
    this._cachedInstCursor = instCursor;
    this._cachedBoneCursor = boneCursor;
    this._lastFullWalkFrame = frameCounter;

    __native.renderFrame(
      vpBuf,
      lightBuf,
      drawInts,
      drawFloats,
      drawCount,
      instCursor > 0 ? instBuf.subarray(0, instCursor) : instBuf.subarray(0, 0),
      boneCursor > 0 ? boneBuf.subarray(0, boneCursor) : boneBuf.subarray(0, 0),
    );
    this.info.render.frame = frameCounter;
    this.info.render.calls = drawCount;
  }
}

// Drop-in replacement for Three.js PostProcessing (bypasses Bloom/AO/multi-pass!)
export class NativePostProcessing {
  renderer: NativeThreeRenderer;
  outputNode: any = null;
  private _scene: any = null;
  private _camera: any = null;

  constructor(renderer: NativeThreeRenderer, outputNode?: any) {
    this.renderer = renderer;
    if (outputNode) this.outputNode = outputNode;
  }

  private _findPassSceneCam(node: any, depth = 0, seen = new Set<any>()): [any, any] {
    if (!node || typeof node !== "object" || depth > 64 || seen.has(node)) return [null, null];
    seen.add(node);
    if (node.scene && node.camera) return [node.scene, node.camera];
    if (node._scene && node._camera) return [node._scene, node._camera];
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === "renderer" || k === "parent" || k === "_parent" || k === "material" || k === "geometry") continue;
      const v = node[k];
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (let j = 0; j < v.length; j++) {
          const res = this._findPassSceneCam(v[j], depth + 1, seen);
          if (res[0]) return res;
        }
      } else {
        const res = this._findPassSceneCam(v, depth + 1, seen);
        if (res[0]) return res;
      }
    }
    return [null, null];
  }

  render() {
    if (!this._scene && this.outputNode) {
      const [s, c] = this._findPassSceneCam(this.outputNode);
      this._scene = s;
      this._camera = c;
    }
    const sc = this._scene || this.renderer._lastScene;
    const cm = this._camera || this.renderer._lastCamera;
    if (sc && cm) {
      this.renderer.render(sc, cm);
    }
  }
  async renderAsync() { this.render(); }
  dispose() {}
}

// Install global factories used by our surgical entry-point hook
(globalThis as any).__THREERT_CREATE_RENDERER__ = (opts?: any) => new NativeThreeRenderer(opts);
(globalThis as any).__THREERT_CREATE_POST__ = (renderer: any, out?: any) => new NativePostProcessing(renderer, out);
