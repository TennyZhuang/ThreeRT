// A plain browser application, packaged with the museum GLB by check-hybrid.
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const renderer = new THREE.WebGPURenderer({ antialias: true });
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth, innerHeight);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(37, innerWidth / innerHeight, 0.07, 80);
camera.position.set(0, 2.3, 8);
camera.lookAt(0, 1.35, 0);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.35, 0);
controls.update();
controls.addEventListener("change", () => {
  if (Math.abs(camera.position.x) > 0.01) console.log("orbit changed");
});
window.addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  console.log("viewport changed", innerWidth, innerHeight);
});
scene.background = new THREE.Color(0x2a282f);
const url = new URL("../assets/Horse sculpture.glb?version=1", import.meta.url);
const gltf = await new GLTFLoader().loadAsync(url.href);
gltf.scene.traverse(object => {
  if (object instanceof THREE.Mesh && (!object.material.map || !object.material.normalMap)) {
    throw new Error("GLB texture was lost");
  }
});
gltf.scene.scale.setScalar(13.5);
scene.add(gltf.scene, new THREE.HemisphereLight(0xffddbf, 0x424858, 2));
const key = new THREE.DirectionalLight(0xffeded, 4);
key.position.set(-5, 5, 5);
scene.add(key);
const missing = await fetch("assets/missing.png");
if (missing.status !== 404) throw new Error("Missing file should return 404");
renderer.setAnimationLoop(() => renderer.render(scene, camera));
