// Same HDR format and scene, one additional fill light in the mirror.
// The two cameras need independent render objects even in raster mode.
import * as T from "three/webgpu";
import { texture } from "three/tsl";

const renderer = new T.WebGPURenderer();
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(50, 1.6, 0.1, 30);
camera.position.set(0, 0, 5);
const auxiliary = camera.clone();
auxiliary.position.x = 0.2;
const sun = new T.DirectionalLight(0xffeecc, 3);
sun.castShadow = true;
sun.position.set(-3, 6, 5);
const fill = new T.HemisphereLight(0xffffff, 0x334444, 0.35);
fill.layers.set(2);
auxiliary.layers.enable(2);
scene.add(sun, fill);
const g = new T.BoxGeometry(0.62, 0.62, 0.62);
const m = new T.MeshStandardMaterial({ color: 0x66ddcc });
for (let i = 0; i < 6; i++) {
  const box = new T.Mesh(g, m);
  box.position.x = (i - 2.5) * 0.82;
  box.receiveShadow = box.castShadow = true;
  scene.add(box);
}
const offscreen = new T.RenderTarget(128, 80, { type: T.HalfFloatType });
const main = new T.RenderTarget(320, 200, { type: T.HalfFloatType });
main.texture.userData.threeRTMainView = true;
const display = new T.NodeMaterial();
display.fragmentNode = texture(main.texture);
const screen = new T.QuadMesh(display);
const device = (renderer.backend as unknown as { device: GPUDevice }).device;
const create = device.createBuffer.bind(device);
let buffers = 0, frame = 0;
device.createBuffer = descriptor => { buffers++; return create(descriptor); };
await renderer.setAnimationLoop(() => {
  buffers = 0;
  renderer.setRenderTarget(offscreen);
  renderer.render(scene, auxiliary);
  renderer.setRenderTarget(main);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  screen.render(renderer);
  console.log("view buffers", ++frame, buffers);
});
