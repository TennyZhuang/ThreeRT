// Seven distances with matching projected size. Each pair has a sloping
// panel and a flat one. Nearer panels can cast real shadows on their
// neighbours. Neither the shadows nor the sky should change with near.
import * as T from "three/webgpu";

declare const __native: { sys: { shot(path: string): void } };
const test = (globalThis as typeof globalThis & { rangeTest?: { directory: string; stride: number } }).rangeTest;
const renderer = new T.WebGPURenderer({ antialias: false });
document.body.appendChild(renderer.domElement);
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new T.Scene();
const aspect = innerWidth / innerHeight;
const camera = new T.PerspectiveCamera(50, aspect, 0.085, 790);
camera.position.set(10, -3, -21.725);
const sky = new T.DataTexture(new Uint8Array(32 * 16 * 4).fill(255),32,16);
sky.minFilter = sky.magFilter = T.LinearFilter;
sky.mapping = T.EquirectangularReflectionMapping;
sky.needsUpdate = true;
scene.environment = sky;
const lamp = new T.DirectionalLight(0xffffff, Math.PI);
lamp.position.set(0.0, 0.0, 1);
lamp.castShadow = true;
scene.add(lamp);
const grey = new T.MeshStandardMaterial({ color: 0xbcbcbc, roughness: 1, side: T.DoubleSide });
const ranges = [6, 32, 73, 99, 157, 213, 348];
const f = Math.tan(T.MathUtils.degToRad(camera.fov * 0.5));
for (const [i, range] of ranges.entries()) {
  const scale = range * f;
  for (const side of [-1, 1]) {
    const panel = new T.Mesh(new T.PlaneGeometry(1.77 * scale * aspect / ranges.length, 0.87 * scale), grey);
    panel.position.copy(camera.position);
    panel.position.x += scale * aspect * (2 * (i + 0.5) / ranges.length - 1);
    panel.position.y += scale * side * 0.488;
    panel.position.z -= range;
    if (side > 0) panel.rotation.x = 0.17;
    panel.castShadow = panel.receiveShadow = true;
    scene.add(panel);
  }
}
const stride = test?.stride ?? 60;
let frame = 0;
await renderer.setAnimationLoop(() => {
  const step = Math.floor(frame / stride) % 4;
  camera.near = step % 2 === 0 ? 2.4 : 0.085;
  camera.updateProjectionMatrix();
  lamp.intensity = step < 2 ? Math.PI : 0;
  scene.environmentIntensity = step < 2 ? 0 : 1;
  renderer.render(scene, camera);
  if (test && frame % stride === stride - 2) {
    const stats = (renderer as T.WebGPURenderer & { getHybridStats?: () => Record<string, unknown> }).getHybridStats?.();
    if (!stats?.active || stats.rasterReason || (step >= 2 && !stats.tracedSky)) throw Error(JSON.stringify(stats));
    __native.sys.shot(test.directory + "/0" + step + ".png");
  }
  frame++;
});
