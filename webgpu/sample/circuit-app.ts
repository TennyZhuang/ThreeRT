// Browser entry for the one-command native build. This file deliberately
// uses only three.js, window events and the same procedural assets as scene 1.
import { ACESFilmicToneMapping, WebGPURenderer } from "three/webgpu";
import { circuit } from "./demos/circuit.ts";

const renderer = new WebGPURenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
renderer.toneMapping = ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);
await renderer.init();

const demo = circuit();
renderer.toneMappingExposure = demo.exposure;
const keys = new Set<string>();
window.addEventListener("keydown", e => keys.add(e.code));
window.addEventListener("keyup", e => keys.delete(e.code));
window.addEventListener("blur", () => keys.clear());
window.addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  demo.camera.aspect = innerWidth / innerHeight;
  demo.camera.updateProjectionMatrix();
});

let last = 0, time = 0;
renderer.setAnimationLoop(now => {
  const delta = last ? Math.min(0.1, (now - last) / 1000) : 0;
  time += delta;
  last = now;
  const left = keys.has("KeyA") || keys.has("ArrowLeft");
  const right = keys.has("KeyD") || keys.has("ArrowRight");
  const boost = keys.has("KeyW") || keys.has("ArrowUp");
  demo.update(time, delta, Number(left) | Number(right) << 1 | Number(boost) << 2);
  renderer.render(demo.scene, demo.camera);
});
