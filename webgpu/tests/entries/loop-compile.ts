// Compile while a loader is running, then present the same scene both
// continuously and on demand. Use only public Three.js APIs.
import * as T from "three/webgpu";

const renderer = new T.WebGPURenderer({ antialias: false });
renderer.setSize(innerWidth, innerHeight, false);
await renderer.init();
const camera = new T.OrthographicCamera(-1.6, 1.6, 1, -1, 0.1, 10);
camera.position.z = 2;
const scene = new T.Scene();
const sun = new T.DirectionalLight(0xffffff, 2);
sun.position.set(2, 3, 4);
const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ color: 0xe06024 }));
scene.add(mesh, sun);
let prepared = 0;
scene.onBeforeRender = () => {
  prepared++;
};
await renderer.setAnimationLoop(() => {});
await renderer.compileAsync(scene, camera);
if (prepared !== 1) throw Error("The loader did not complete the Three.js compile");
renderer.render(scene, camera);
await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
await renderer.setAnimationLoop(null);
// With no future animation frame, compile must wait for a usable variant.
await renderer.compileAsync(scene, camera);
renderer.render(scene, camera);
