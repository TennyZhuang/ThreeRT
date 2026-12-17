// Additional interpolants travel once per geometry layout. Preserve the
// original index buffer, including nonzero group offsets. Each input costs
// one vec4 per unique vertex OR per source instance, never per TLAS copy.
import * as T from "three/webgpu";
import type { HybridAttribute } from "./types.ts";
import { TriangleTable, type TriangleBlock } from "./hybrid-triangles.ts";

type Attribute = NonNullable<HybridAttribute["source"]>;
const raw = (a: Attribute) => a instanceof T.InterleavedBufferAttribute ? a.data : a;
export function divisor(a: Attribute, instanced = false) {
  const v = raw(a);
  if (v instanceof T.InstancedBufferAttribute || v instanceof T.InstancedInterleavedBuffer) return v.meshPerAttribute;
  return Number(instanced || !!(a as T.InstancedBufferAttribute).isInstancedBufferAttribute);
}

// RenderObject.getDrawParameters gives the geometry precedence over
// Mesh.count. The default Infinity has no finite buffer layout, so infer
// the available capacity from divisors when the application left it unset.
export function drawInstances(o: T.Mesh | T.Sprite | T.Line | T.Points) {
  const g=o.geometry;
  let count = (o as T.Mesh).count ?? 1;
  if (g instanceof T.InstancedBufferGeometry) {
    count = g.instanceCount;
    if (count === Infinity) {
      for (const a of Object.values(g.attributes)) {
        const stride = divisor(a);
        if (stride > 0) count = Math.min(count,a.count*stride);
      }
      if (count === Infinity) count = 1;
    }
  }
  return Number.isFinite(count) ? Math.max(0,Math.floor(count)) : 0;
}

export type Dependency = { name: string; source?: Attribute; instanced?: boolean; signature: number };
export function inputShape(g: T.BufferGeometry, instances: number, name: string, source?: Attribute, instanced?: boolean) {
  const a = source ?? g.getAttribute(name);
  if (!a || a.itemSize < 1 || a.itemSize > 4 || !Number.isInteger(a.itemSize) ||
      a instanceof T.StorageBufferAttribute || a instanceof T.StorageInstancedBufferAttribute ||
      !(a instanceof T.BufferAttribute || a instanceof T.InterleavedBufferAttribute)) return 0;
  const d = divisor(a,instanced);
  if (!Number.isSafeInteger(d) || d < 0 || !Number.isSafeInteger(a.count) ||
      a.count < (d ? Math.ceil(instances/d) : g.getAttribute("position").count)) return 0;
  return d ? -a.itemSize : a.itemSize;
}

export function resolver(g: T.BufferGeometry, instances: number, reads: Dependency[]) {
  return (name: string, source?: Attribute, instanced?: boolean) => {
    const signature = inputShape(g,instances,name,source,instanced);
    if (!reads.some(d => d.name === name && d.source === source && d.instanced === instanced)) {
      reads.push({ name,source,instanced,signature });
    }
    if (signature) return { name, size: Math.abs(signature), instanced: signature < 0, source };
  };
}

export function writeAttribute(data: Float32Array, offset: number, a: Attribute, k: number) {
  data[offset] = a.getX(k);
  data[offset+1] = a.itemSize > 1 ? a.getY(k) : 0;
  data[offset+2] = a.itemSize > 2 ? a.getZ(k) : 0;
  data[offset+3] = a.itemSize > 3 ? a.getW(k) : 1;
}

type Slot = TriangleBlock & {
  inputs: Attribute[];
  divisors: number[];
  versions: number[];
  index: T.BufferAttribute | null;
  indexVersion?: number;
  channels: number[];
};

export class HitAttributes extends TriangleTable<Slot> {
  private readonly layouts = new Map<string,WeakMap<T.BufferGeometry,Slot>>();
  private readonly usedLayouts = new Set<string>();
  private readonly ids = new WeakMap<Attribute,number>();
  private id = 0;
  private key(a: HybridAttribute) {
    if (!a.source) return a.name;
    if (!this.ids.has(a.source)) this.ids.set(a.source,++this.id);
    return this.ids.get(a.source)!;
  }

  begin() {
    super.begin();
    this.usedLayouts.clear();
  }

  layout(limit: number) {
    super.layout(limit);
    // bufferAttribute() can introduce a fresh source every frame.
    // Keep only layouts that actually still address live triangle blocks.
    for (const key of this.layouts.keys()) if (!this.usedLayouts.has(key)) this.layouts.delete(key);
  }

  add(g: T.BufferGeometry, declared: readonly HybridAttribute[] | undefined, uvMask: number) {
    if (!declared?.length && !uvMask) return;
    const columns = declared?.slice() ?? [];
    const channels = [0,0,0];
    for (let channel = 1; channel <= 3; channel++) {
      if (!(uvMask & (1 << channel))) continue;
      const name = "uv" + channel;
      if (inputShape(g,1,name) !== 2) continue;
      let id = columns.findIndex(a => !a.source && a.name === name);
      if (id < 0) id = columns.push({ name,size:2,instanced:false }) - 1;
      channels[channel-1] = id+1;
    }
    if (!columns.length) return;
    const key = JSON.stringify([channels,columns.map(a=>[this.key(a),a.instanced])]);
    this.usedLayouts.add(key);
    let cache = this.layouts.get(key);
    if (!cache) this.layouts.set(key, cache = new WeakMap());
    const known = cache.get(g);
    if (known?.frame === this.frame) return known;
    const inputs = columns.map(a => a.source ?? g.getAttribute(a.name));
    const divisors = inputs.map((a,k) => divisor(a,columns[k].instanced));
    const index = g.index;
    const indexed = index && divisors.some(d => !d);
    const length = 1 + columns.length + (indexed ? Math.floor(index.count/3) : 0) +
      inputs.reduce((size,a) => size+a.count,0);
    const b = this.claim(cache,g,length);
    if (b.index !== index || b.indexVersion !== index?.version || index?.usage === T.DynamicDrawUsage ||
        inputs.some((a,j) => a !== b.inputs?.[j] || b.divisors[j] !== divisors[j] ||
          raw(a).version !== b.versions[j] || raw(a).usage === T.DynamicDrawUsage)) {
      b.dirty = true;
      b.inputs = inputs;
      b.divisors = divisors;
      b.versions = inputs.map(a => raw(a).version);
      b.index = index;
      b.indexVersion = index?.version;
      b.channels = channels;
    }
    return b;
  }

  protected encode(b: Slot, data: Uint32Array) {
    const out = new Float32Array(data.buffer,data.byteOffset,data.length);
    const at = b.offset*4;
    data.set(b.channels,at);
    let cursor = 1+b.inputs.length;
    data[at+3] = 0;
    if (b.index && b.divisors.some(d=>!d)) {
      data[at+3] = cursor;
      const ix = b.index.array;
      for (let j=0; j+2<ix.length; j+=3) {
        const o = at+4*cursor++;
        data[o] = ix[j]; data[o+1] = ix[j+1]; data[o+2] = ix[j+2];
      }
    }
    b.inputs.forEach((a,j) => {
      data[at+4*(j+1)] = cursor;
      data[at+4*(j+1)+1] = b.divisors[j];
      for (let k=0; k<a.count; k++) writeAttribute(out, at+4*cursor++, a, k);
    });
  }
}

export const attributesWGSL = /* wgsl */ `
@group(0) @binding(50) var<storage, read> interpolants: array<vec4u>;

// The address is one-based so a regular surface can share the same shader.
fn readAttribute(address: u32, tri: u32, b: vec2f, instance: u32, column: u32) -> vec4f {
  if (address == 0u) { return vec4f(0); }
  let block = address-1u;
  let desc = interpolants[address+column];
  let data = block+desc.x;
  if (desc.y != 0u) { return bitcast<vec4f>(interpolants[data+instance/desc.y]); }
  let indices = interpolants[block].w;
  var vertices = vec3u(3u*tri)+vec3u(0,1,2);
  if (indices > 0u) { vertices = interpolants[block+indices+tri].xyz; }
  return bitcast<vec4f>(interpolants[data+vertices.x])*(1.0-b.x-b.y)
    + bitcast<vec4f>(interpolants[data+vertices.y])*b.x + bitcast<vec4f>(interpolants[data+vertices.z])*b.y;
}
`;

// Set once at the start of each standard surface or coverage evaluation.
// Explicit TSL coordinates bypass this lookup, including texture(..., uv(1)).
export const channelsWGSL = /* wgsl */ `
var<private> uvAddress: u32;
var<private> uvTriangle: u32;
var<private> uvBary: vec2f;
fn setChannels(row: MaterialRow, tri: u32, b: vec2f) {
  uvAddress = u32(row.inputs.x);
  uvTriangle = u32(row.inputs.y)+tri;
  uvBary = b;
}
fn uvChannel(uv: vec2f, channel: u32) -> vec2f {
  if (channel == 0u || uvAddress == 0u) { return uv; }
  let id = interpolants[uvAddress-1u][channel-1u];
  if (id == 0u) { return uv; }
  return readAttribute(uvAddress,uvTriangle,uvBary,0u,id-1u).xy;
}
`;
