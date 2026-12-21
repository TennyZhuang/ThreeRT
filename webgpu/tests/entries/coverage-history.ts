// Fine silhouette coverage alternates with subpixel sampling even when
// the camera, lighting and geometry are stationary.
import * as T from "three/webgpu";

const renderer = new T.WebGPURenderer({ antialias: false });
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = T.NoToneMapping;
const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, .1, 12);
camera.position.z = 3;
const scene = new T.Scene();
const wall = new T.Mesh(new T.PlaneGeometry(12, 8), new T.MeshStandardMaterial({
  color: 0xaaaaaa, emissive: 0xaaaaaa,
}));
wall.receiveShadow = true;
scene.add(wall);
const grille = new T.Group();
const pixel = 4 * Math.tan(Math.PI / 6) / innerHeight;
const strip = new T.PlaneGeometry(1.3 * pixel, 6);
const dark = new T.MeshStandardMaterial({ color: 0x080808, emissive: 0x131313 });
for (let x = -innerWidth; x < innerWidth; x += 7) {
  const slat = new T.Mesh(strip, dark);
  slat.position.set(x * pixel, 0, 1);
  slat.rotation.z = .46;
  slat.castShadow = true;
  grille.add(slat);
}
const lamp = new T.PointLight(0xffffff, 0, 1.4);
lamp.position.z = .8;
lamp.castShadow = true;
scene.add(grille, lamp);
let frame = 0;
await renderer.setAnimationLoop(() => {
  if (frame === 32) grille.position.x = 20;
  lamp.intensity = frame >= 36 && frame < 40 ? 2 : 0;
  renderer.render(scene, camera);
  frame++;
});
