// A subclass with a custom pose getter takes the general path. Comparing
// that run with stock InstancedMesh exercises reuse without a renderer flag.
import * as THREE from "three/webgpu";
import { MeshletDrawingPipeline } from "three/addons/pipelines/MeshletDrawingPipeline.js";
import { VisibilityBufferDrawingPipeline } from "three/addons/pipelines/VisibilityBufferDrawingPipeline.js";

class ReadThrough extends THREE.InstancedMesh {
  override getMatrixAt(index: number, matrix: THREE.Matrix4) {
    return super.getMatrixAt(index, matrix);
  }
}
const { historyMode } = globalThis as typeof globalThis & { historyMode: string };
const Mesh = historyMode === "rescan" ? ReadThrough : THREE.InstancedMesh;
const renderer = new THREE.WebGPURenderer();
// Exact LOD leaves one guide attachment. The visibility buffer still needs
// the hardware vertex path for that attachment, including the uncolored mesh.
const pipeline = historyMode === "visibility" ? new VisibilityBufferDrawingPipeline({ lodThreshold: 0 })
  : historyMode === "meshlet" ? new MeshletDrawingPipeline() : null;
if (pipeline) renderer.drawingPipeline = pipeline;
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 30);
camera.position.set(1.5, 3, 5);
camera.lookAt(0, 0.4, 0);
const alternate = camera.clone();
alternate.position.x = -1.5;
alternate.lookAt(0, 0.4, 0);
alternate.layers.enable(3);
let view = camera;
const sun = new THREE.DirectionalLight(0xffefdd, 3);
sun.position.set(-2, 4, 1);
sun.castShadow = true;
// Opaque graphs can discard pixels even when alphaTest is zero. Keep this
// receiver on its original material while the cubes draw indirectly.
const ground = new THREE.MeshStandardNodeMaterial({ color: 0x7799aa, roughness: 0.05, metalness: 0.7 });
ground.opacityNode = THREE.TSL.Fn(() => {
  THREE.TSL.Discard(THREE.TSL.uv().x.lessThan(0.36));
  return THREE.TSL.float(1);
})();
const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12),ground);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
const parent = new THREE.Group();
const geometry = new THREE.BoxGeometry(0.64, 0.9, 0.64);
const material = new THREE.MeshStandardMaterial({ color: 0xffdddd });
// Cross the run threshold and shrink below it during the sequence.
const copies = 36;
const cubes = new Mesh(geometry, material, copies);
const other = new Mesh(geometry, material.clone(), 1);
cubes.castShadow = other.castShadow = true;
cubes.frustumCulled = other.frustumCulled = false;
const pose = new THREE.Matrix4();
for (let i = 0; i < 4; i++) {
  cubes.setMatrixAt(i, pose.makeTranslation(i - 1.5, 0.45, 0));
  cubes.setColorAt(i, new THREE.Color().setHSL(i / 4, 0.8, 0.5));
}
for (let i = 4; i < copies; i++) {
  const x = ((i - 4) % 8 - 3.5) * 0.55;
  const z = 1.25 + Math.floor((i - 4) / 8) * 0.5;
  cubes.setMatrixAt(i, pose.makeScale(0.4, 0.4, 0.4).setPosition(x, 0.18, z));
  cubes.setColorAt(i, new THREE.Color().setHSL(i / copies, 0.6, 0.5));
}
other.position.set(0, 0.45, -1.25);
parent.add(cubes);
scene.add(sun, new THREE.HemisphereLight(0xaabbee, 0x493326), floor, parent, other);
// A coherent fallback can produce exactly the same image. Exercise the
// actual addon and require indirect draws in both submissions as well.
let guides = 0, color = 0, receivers = 0;
if (pipeline) {
  await renderer.compileAsync(scene, camera);
  const draw = renderer.renderObject.bind(renderer);
  renderer.renderObject = (object, world, eye, geometry, material, ...args) => {
    if (world === scene && eye === view && object === floor && !geometry.indirect) receivers++;
    if (world === scene && eye === view && geometry.indirect) {
      if (material instanceof THREE.MeshBasicNodeMaterial) guides++;
      else color++;
    }
    draw(object, world, eye, geometry, material, ...args);
  };
}
let frame = 0;
renderer.setAnimationLoop(() => {
  switch (frame++) {
    case 2:
      cubes.setMatrixAt(2, pose.makeTranslation(0.3, 1.2, 0.5));
      cubes.instanceMatrix.addUpdateRange(32, 16);
      cubes.instanceMatrix.needsUpdate = true;
      break;
    case 4: parent.rotation.y = 0.35; break;
    case 5: cubes.setColorAt(0, new THREE.Color(0x1122ff)); cubes.instanceColor!.needsUpdate = true; break;
    case 6: material.emissive.set(0x661100); break;
    case 7: material.roughness = 0.3; material.metalness = 0.6; break;
    case 8: scene.remove(parent); scene.add(parent); break;
    case 9: cubes.count = 2; break;
    case 10: other.visible = false; break;
    case 11: cubes.count = copies; break;
    case 12: other.visible = true; break;
    case 13: cubes.castShadow = false; break;
    case 14: cubes.setMatrixAt(1, pose.makeScale(0, 0, 0)); cubes.instanceMatrix.needsUpdate = true; break;
    case 16: cubes.setMatrixAt(1, pose.makeTranslation(-1, 1.4, 0.5)); cubes.instanceMatrix.needsUpdate = true; break;
    case 17: geometry.translate(0, 0.2, 0); break;
    case 18: material.needsUpdate = true; break;
    case 19: parent.visible = false; break;
    case 20: parent.visible = true; cubes.castShadow = true; break;
    case 21: camera.position.x += 0.05; break;
    case 23: cubes.count = 0; break;
    case 24: cubes.count = copies; break;
    case 25: scene.remove(parent); break;
    case 26: scene.add(parent); break;
    case 27: cubes.castShadow = false; cubes.layers.set(3); break;
    case 28: view = alternate; break;
    case 29: view = camera; break;
    case 30: cubes.layers.set(0); cubes.castShadow = true; break;
  }
  // The boxes have just one detail level. Changing the guide attachments
  // during motion must leave the image and accumulated history unchanged.
  if (pipeline) pipeline.lodThreshold = frame >= 3 && frame < 12 ? 0 : 1;
  guides = color = receivers = 0;
  renderer.render(scene, view);
  if (pipeline && receivers !== 2) throw new Error(`Missing direct coverage at frame ${frame}`);
  if (pipeline && (!guides || guides !== color)) throw new Error(`Meshlet frame ${frame} drew ${guides} guides and ${color} color batches`);
});
