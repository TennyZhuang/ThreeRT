// Controlled workload for the CPU profiler. One shared draw geometry, fixed
// camera and screen coverage. Test both adjacent and scattered changes.
import {
  WebGPURenderer, Scene, OrthographicCamera, DirectionalLight, HemisphereLight,
  InstancedMesh, BoxGeometry, MeshStandardMaterial, MeshStandardNodeMaterial, Matrix4,
} from "three/webgpu";
import { positionLocal, uv, vec3 } from "three/tsl";

const [width, moving, batches, spread, deform] = (globalThis as typeof globalThis & {
  instanceGrid: [number, number, number, boolean, boolean?];
}).instanceGrid;
const renderer = new WebGPURenderer();
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new Scene();
const aspect = innerWidth / innerHeight;
const camera = new OrthographicCamera(-aspect, aspect, 1, -1, 0.1, 8);
camera.position.z = 3;
const sun = new DirectionalLight(0xffffff, 2);
sun.position.set(0.8, 0.5, 1);
sun.castShadow = true;
scene.add(sun, new HemisphereLight(0xcceeff, 0x335566, 0.5));
const pitch = 1.95 / width;
const geometry = new BoxGeometry(pitch * 0.85, pitch * 0.85, pitch);
const settings = { color: 0x78a7cf, roughness: 0.55 };
const material = deform ? new MeshStandardNodeMaterial(settings) : new MeshStandardMaterial(settings);
if (material instanceof MeshStandardNodeMaterial) {
  // Different bends after instance placement. A cutout also exercises
  // candidate intersections and the local UV lookup for each copy.
  material.positionNode = positionLocal.add(vec3(0, 0, positionLocal.x.mul(6).sin().mul(pitch * 0.15)));
  material.maskNode = uv().x.greaterThan(0.125);
}
const matrix = new Matrix4();
const total = width * width, size = total / batches;
const stride = moving && spread ? total / moving : 1;
const updates: { cubes: InstancedMesh; count: number }[] = [];
for (let start = 0; start < total; start += size) {
  const cubes = new InstancedMesh(geometry, material, size);
  cubes.castShadow = cubes.receiveShadow = true;
  cubes.frustumCulled = false;
  for (let i = 0; i < size; ++i) {
    const x = (start + i) % width, y = Math.floor((start + i) / width);
    cubes.setMatrixAt(i, matrix.makeTranslation((x + 0.5 - width / 2) * pitch, (y + 0.5 - width / 2) * pitch, 0));
  }
  cubes.instanceMatrix.needsUpdate = true;
  scene.add(cubes);
  // All tested strides and batch sizes are powers of two.
  const count = Math.min(Math.ceil(size / stride), moving - start / stride);
  if (count > 0 && start % stride === 0) updates.push({ cubes, count });
}
let frame = 0;
renderer.setAnimationLoop(() => {
  if (moving) {
    const z = Math.sin(++frame * 0.08) * pitch;
    for (const { cubes, count } of updates) {
      const attr = cubes.instanceMatrix;
      for (let i = 0; i < count; ++i) {
        attr.array[16 * i * stride + 14] = z;
        if (stride > 1) attr.addUpdateRange(16 * i * stride, 16);
      }
      if (stride === 1) attr.addUpdateRange(0, count * 16);
      attr.needsUpdate = true;
    }
  }
  renderer.render(scene, camera);
});
