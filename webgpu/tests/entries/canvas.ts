// This fixture deliberately imports only public three.js. It does two canvas
// draws and one offscreen draw per animation frame, and uses an orthographic
// camera. A game can register input handlers before it creates the renderer.
import * as THREE from "three/webgpu";

const canvas = document.createElement("canvas");
canvas.id = "viewport";
canvas.width = innerWidth;
canvas.height = innerHeight;
canvas.addEventListener("pointerdown", e => console.log("canvas pointer", e.target === canvas));
document.body.appendChild(canvas);
if (document.getElementById("viewport") !== canvas || document.querySelector("canvas") !== canvas)
  throw new Error("Lost the application canvas");

const paint = document.createElement("canvas");
paint.width = paint.height = 16;
const ctx = paint.getContext("2d")!;
ctx.fillStyle = "#ed8844";
ctx.fillRect(0, 0, 16, 16);
if (paint.getContext("2d") !== ctx || paint.getContext("webgpu") !== null)
  throw new Error("Incompatible canvas context reused");

const renderer = new THREE.WebGPURenderer({ canvas });
await renderer.init();
if (renderer.domElement !== canvas || canvas.getContext("webgpu")?.canvas !== canvas)
  throw new Error("The renderer replaced the user canvas");
renderer.setSize(innerWidth, innerHeight);
window.addEventListener("resize", () => renderer.setSize(innerWidth, innerHeight));

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-3, 3, 2, -2, 0.1, 100);
camera.position.set(4, 3, 6);
camera.lookAt(0, 0, 0);
const key = new THREE.PointLight(0xffffff, 90);
key.position.set(-2, 4, 2);
key.castShadow = true;
const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(paint) }));
cube.castShadow = cube.receiveShadow = true;
const plane = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), new THREE.MeshStandardMaterial({ color: 0x6878ae }));
plane.position.y = -0.65;
plane.rotation.x = -Math.PI / 2;
plane.receiveShadow = true;
scene.add(cube, plane, key, new THREE.HemisphereLight(0xffffff, 0x5577ff, 0.6));

const preview = new THREE.RenderTarget(97, 59);
const overlay = new THREE.Scene();
overlay.background = new THREE.Color(0x02dba8);
let frame = 0;
function step() {
  cube.rotation.y = ++frame / 10;
  renderer.setRenderTarget(preview);
  renderer.render(scene, camera);
  if (renderer.getRenderTarget() !== preview) throw new Error("Auxiliary target changed");
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  renderer.setScissor(0, 0, 50, 48);
  renderer.setScissorTest(true);
  renderer.render(overlay, camera);
  if (!renderer.getScissorTest()) throw new Error("Scissor state leaked");
  renderer.setScissorTest(false);
  console.log("canvas frame", frame);
  requestAnimationFrame(step);
}
requestAnimationFrame(step);
