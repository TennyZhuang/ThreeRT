// An on-demand view without an animation loop.
import { WebGPURenderer, Scene, Color, PerspectiveCamera, Mesh, SphereGeometry, MeshBasicMaterial } from "three/webgpu";
const renderer = new WebGPURenderer();
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new Scene();
scene.background = new Color(0x112344);
const camera = new PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 10);
camera.position.z = 3;
scene.add(new Mesh(new SphereGeometry(0.8), new MeshBasicMaterial({ color: 0xff8337 })));
renderer.render(scene, camera);
