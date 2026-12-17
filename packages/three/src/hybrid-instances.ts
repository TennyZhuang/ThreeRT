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
  private readonly local: Uint32Array;
  private colors?: Uint32Array;
  private readonly world = new THREE.Matrix4();
  private stamp: readonly unknown[] = [];
  private surface?: Float32Array;
  frame = -1;

  constructor(count: number) {
    this.slots = new Int32Array(count);
    this.local = new Uint32Array(count * 16);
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

  begin(mesh: THREE.InstancedMesh, stamp: readonly unknown[], continuous: boolean) {
    const reuse = continuous && this.world.equals(mesh.matrixWorld) &&
      this.stamp.length === stamp.length && stamp.every((v, i) => v === this.stamp[i]);
    this.stamp = stamp;
    this.world.copy(mesh.matrixWorld);
    // A pool can grow or shrink without touching the surviving prefix. Tail
    // slots may have been freed and assigned to a different mesh in between.
    this.slots.fill(CHANGED, reuse ? this.count : 0, mesh.count);
    this.count = mesh.count;
    this.diff(mesh.instanceMatrix, this.local, mesh.count, reuse);
    if (mesh.instanceColor) {
      this.colors ??= new Uint32Array(this.slots.length * 3);
      this.diff(mesh.instanceColor, this.colors, mesh.count, reuse);
    } else this.colors = undefined;
  }

  // Material fields, texture indices, and triangle/UV offsets can all change
  // independently of transforms. The hit row is shared before per-instance tint.
  sameSurface(row: Float32Array) {
    if (this.surface && row.every((v, i) => v === this.surface![i])) return true;
    this.surface ??= new Float32Array(row.length);
    this.surface.set(row);
    return false;
  }
}

/** Owned by one hybrid pass. Snapshots from an abandoned gather, an invisible
 * batch or a failed submission must never authorize reusing a native slot. */
export class InstanceTracker {
  private batches = new WeakMap<THREE.InstancedMesh, Batch>();
  private committed = -1;

  begin(mesh: THREE.InstancedMesh, frame: number, geometry: THREE.BufferGeometry, positions: GPUBuffer,
      indices: GPUBuffer | null, mask: number, history?: object) {
    if (!comparable(mesh)) return;
    const p = geometry.getAttribute("position") as THREE.BufferAttribute;
    const idx = geometry.index;
    if (p.usage === THREE.DynamicDrawUsage || idx?.usage === THREE.DynamicDrawUsage) return;
    // Revalidate resources even when the local matrix array is unchanged.
    // A new history object also denotes a fresh sequence of motion IDs.
    const material = mesh.material as THREE.Material;
    const stamp = [mesh.instanceMatrix, mesh.instanceColor, mask, geometry,
      positions, p, p.version, p.count, indices, idx, idx?.version, idx?.count,
      idx?.array.BYTES_PER_ELEMENT, material, material.version, history];
    let batch = this.batches.get(mesh);
    if (!batch || batch.slots.length < mesh.count) {
      const grown = Math.min(mesh.instanceMatrix.count, (batch?.slots.length ?? 0) * 2);
      batch = new Batch(Math.max(mesh.count, grown));
      this.batches.set(mesh, batch);
    }
    batch.begin(mesh, stamp, this.committed === frame - 1 && batch.frame === frame - 1);
    batch.frame = frame;
    return batch;
  }

  commit(frame: number) { this.committed = frame; }
  clear() { this.batches = new WeakMap(); this.committed = -1; }
}
