// Build with --html webgpu/sample/dom-controls.html. This entry only uses
// three.js and DOM APIs. Both the controls and the canvas live in one document.
import * as THREE from "three/webgpu";

const canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
const finish = document.querySelector("select")!;
const speed = document.querySelector("input")!;
const output = document.querySelector("output")!;
const button = document.querySelector("button")!;
const grab = document.querySelector<HTMLButtonElement>("#grab")!;
const hint = document.querySelector("footer")!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
renderer.setPixelRatio(devicePixelRatio);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x19354c);
const camera = new THREE.PerspectiveCamera(41, 1, 0.1, 50);
camera.position.z = 6.4;
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
resize();
addEventListener("resize", resize);
await renderer.init();

const material = new THREE.MeshStandardMaterial({ color: finish.value, metalness: 0.35, roughness: 0.32 });
const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(1.05, 0.38, 200, 32), material);
knot.position.x = 0.85;
knot.rotation.x = 0.5;
const key = new THREE.DirectionalLight(0xffefd4, 4);
key.position.set(-3, 5, 4);
key.castShadow = knot.castShadow = knot.receiveShadow = true;
const rim = new THREE.DirectionalLight(0xa0e9ff, 5);
rim.position.set(3, 2, -4);
scene.add(knot, key, rim, new THREE.HemisphereLight(0xfff6ee, 0x7799cc, 1.3));

let playing = true;
finish.addEventListener("change", () => material.color.set(finish.value));
speed.addEventListener("input", () => { output.textContent = speed.valueAsNumber.toFixed(1) + "×"; });
button.addEventListener("click", () => {
  playing = !playing;
  button.textContent = playing ? "Pause rotation" : "Resume rotation";
});
const locked = () => document.pointerLockElement === canvas;
grab.addEventListener("click", () => {
  canvas.requestPointerLock().catch(() => { hint.textContent = "Pointer lock unavailable. Drag to turn."; });
});
document.addEventListener("pointerlockchange", () => {
  grab.textContent = locked() ? "Esc to release" : "Lock pointer";
  hint.textContent = locked() ? "Move to turn · Click to release" : "Drag the knot to turn it";
});
canvas.addEventListener("click", () => { if (locked()) document.exitPointerLock(); });
canvas.addEventListener("pointerdown", e => { if (!locked()) canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", e => {
  if (!locked() && !canvas.hasPointerCapture(e.pointerId)) return;
  knot.rotation.y += e.movementX * 0.012;
  knot.rotation.x += e.movementY * 0.012;
});
let previous = 0;
renderer.setAnimationLoop(time => {
  const dt = Math.min(0.05, (time - previous) / 1000);
  previous = time;
  if (playing) knot.rotation.y += 0.45 * dt * speed.valueAsNumber;
  renderer.render(scene, camera);
});
