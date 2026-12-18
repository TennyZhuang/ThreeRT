import * as THREE from "three/webgpu";

// Only ordinary CPU-backed Three instances can be compared by their arrays.
// A custom getter may synthesize a different pose or color on every call.
function comparable(mesh: THREE.InstancedMesh) {
  const { count, instanceMatrix: m, instanceColor: c } = mesh;
  const plain = (a: THREE.InstancedBufferAttribute, width: number) =>
    a.array instanceof Float32Array && a.array.buffer instanceof ArrayBuffer &&
    a.itemSize === width && a.array.length >= count * width && !a.normalized;
  const p = THREE.BufferAttribute.prototype;
  return Number.isSafeInteger(count) && count > 0 && count <= (1 << 20) &&
    mesh.getMatrixAt === THREE.InstancedMesh.prototype.getMatrixAt && plain(m, 16) &&
    (!c || (plain(c, 3) && c.getX === p.getX && c.getY === p.getY && c.getZ === p.getZ));
}

// -1 means a non-invertible transform. It must stay absent until edited.
// A changed instance takes the normal path, including native slot allocation.
export const CHANGED = -2;

class Batch {
  readonly slots: Int32Array;
  private count = 0;
  private readonly local?: Uint32Array;
  private colors?: Uint32Array;
  private readonly world = new THREE.Matrix4();
  private readonly bindings: unknown[] = [];
  private cursor = 0;
  private changed = false;
  private surface?: Float32Array;
  frame = -1;

  constructor(count: number, instanced: boolean) {
    this.slots = new Int32Array(count);
    if (instanced) this.local = new Uint32Array(count * 16);
  }

  // A raster upload can consume updateRanges before us. Compare exact words,
  // including unannounced writes, without materializing Matrix4s or hashing.
  private diff(a: THREE.InstancedBufferAttribute, previous: Uint32Array, count: number, reuse: boolean) {
    const width = a.itemSize;
    const now = new Uint32Array(a.array.buffer, a.array.byteOffset, count * width);
    if (!reuse) { previous.set(now); return; }
    const slots = this.slots;
    for (let i = 0; i < now.length; i++) {
      if (previous[i] === now[i]) continue;
      previous[i] = now[i];
      slots[Math.floor(i / width)] = CHANGED;
    }
  }

  // Compare the same sequence of dependencies without allocating a new
  // array per mesh per frame. Live references also disambiguate replacement
  // buffers whose versions and dimensions happen to be identical.
  private check(value: unknown) {
    const at = this.cursor++;
    if (this.bindings[at] !== value) {
      this.bindings[at] = value;
      this.changed = true;
    }
  }

  begin(mesh: THREE.Mesh, continuous: boolean, geometry: THREE.BufferGeometry, positions: GPUBuffer,
      indices: GPUBuffer | null, mask: number, history?: object, sections?: Uint32Array,
      groups?: ReadonlyMap<THREE.Material,object>) {
    const instances = mesh instanceof THREE.InstancedMesh ? mesh : undefined;
    const p = geometry.getAttribute("position") as THREE.BufferAttribute;
    const idx = geometry.index;
    this.cursor = 0;
    this.changed = !continuous;
    this.check(mask);
    this.check(geometry);
    this.check(sections);
    this.check(positions);
    this.check(p);
    this.check(p.version);
    this.check(p.count);
    this.check(indices);
    this.check(idx);
    this.check(idx?.version);
    this.check(idx?.count);
    this.check(idx?.array.BYTES_PER_ELEMENT);
    this.check(mesh.material);
    this.check(Array.isArray(mesh.material) ? undefined : mesh.material.version);
    this.check(history);
    if (instances) {
      this.check(instances.instanceMatrix);
      this.check(instances.instanceColor);
    }
    // Geometry groups share a slot. Each receiving material owns its
    // motion sequence, even after in-place changes to a material array.
    if (groups) for (const [m, track] of groups) {
      this.check(m);
      this.check(m.version);
      this.check(track);
    }
    if (this.bindings.length !== this.cursor) {
      this.bindings.length = this.cursor;
      this.changed = true;
    }
    const reuse = !this.changed && this.world.equals(mesh.matrixWorld);
    if (!reuse) this.world.copy(mesh.matrixWorld);
    if (!instances) {
      if (!reuse) this.slots[0] = CHANGED;
      return;
    }
    // A pool can grow or shrink without touching the surviving prefix. Tail
    // slots may have been freed and assigned to a different mesh in between.
    this.slots.fill(CHANGED, reuse ? this.count : 0, mesh.count);
    this.count = mesh.count;
    this.diff(instances.instanceMatrix, this.local!, mesh.count, reuse);
    if (instances.instanceColor) {
      this.colors ??= new Uint32Array(this.slots.length * 3);
      this.diff(instances.instanceColor, this.colors, mesh.count, reuse);
    } else this.colors = undefined;
  }

  // Material fields, texture indices, and triangle/UV offsets can all change
  // independently of transforms. The hit row is shared before per-instance tint.
  sameSurface(row: Float32Array) {
    if (this.surface) {
      let i=0;
      while (i < row.length && row[i] === this.surface[i]) i++;
      if (i === row.length) return true;
    }
    this.surface ??= new Float32Array(row.length);
    this.surface.set(row);
    return false;
  }
}

/** Owned by one hybrid pass. Snapshots from an abandoned gather, an invisible
 * batch or a failed submission must never authorize reusing a native slot. */
export class InstanceTracker {
  private batches = new WeakMap<THREE.Mesh, Batch>();
  private committed = -1;

  begin(mesh: THREE.Mesh, frame: number, geometry: THREE.BufferGeometry, positions: GPUBuffer,
      indices: GPUBuffer | null, mask: number, history?: object, sections?: Uint32Array,
      groups?: ReadonlyMap<THREE.Material,object>) {
    const instances = mesh instanceof THREE.InstancedMesh ? mesh : undefined;
    if (instances ? !comparable(instances) : mesh.count !== 1) return;
    const p = geometry.getAttribute("position") as THREE.BufferAttribute;
    const idx = geometry.index;
    if (p.usage === THREE.DynamicDrawUsage || idx?.usage === THREE.DynamicDrawUsage) return;
    let batch = this.batches.get(mesh);
    if (!batch || batch.slots.length < mesh.count) {
      const grown = Math.min(instances?.instanceMatrix.count ?? 1, (batch?.slots.length ?? 0) * 2);
      batch = new Batch(Math.max(mesh.count, grown), !!instances);
      this.batches.set(mesh, batch);
    }
    batch.begin(mesh, this.committed === frame - 1 && batch.frame === frame - 1,
      geometry, positions, indices, mask, history, sections, groups);
    batch.frame = frame;
    return batch;
  }

  commit(frame: number) { this.committed = frame; }
  clear() { this.batches = new WeakMap(); this.committed = -1; }
}
