import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(file: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const renderer = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const aspect = innerWidth / innerHeight;
  const camera = new T.PerspectiveCamera(0.65, aspect, 0.01, 3000);
  camera.coordinateSystem = T.WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  const scene = new T.Scene();
  const sun = new T.DirectionalLight(0xffffff, 2.4);
  sun.castShadow = true;
  sun.position.set(0, 0, 9);
  const plane = new T.Mesh(new T.PlaneGeometry(200, 200), new T.MeshStandardMaterial({ side: T.DoubleSide }));
  plane.castShadow = plane.receiveShadow = true;
  scene.add(plane, sun);
  const settings = { shadows: true, aoSamples: 0, shadowSamples: 1, lightRadius: 0, denoiser: "off" } as const;
  const pass = createHybridPass(renderer, settings);
  async function draw(name: string, view: T.Camera = camera, p = pass) {
    await next();
    const projection = view.projectionMatrix.clone();
    const clear = renderer.getClearDepth();
    p.render(scene, view);
    if (!p.stats.active || p.stats.triangles < 2) throw Error(JSON.stringify(p.stats));
    if (!view.projectionMatrix.equals(projection) || renderer.getClearDepth() !== clear)
      throw Error("Internal depth convention escaped the prepass");
    if (name) __native.sys.shot(__THREERT_SHOT_DIR__ + "/depth-" + name + ".png");
  }

  camera.position.set(0, -2, 1).normalize().multiplyScalar(1000);
  camera.lookAt(0, 0, 0);
  renderer.setClearDepth(0.75);
  await draw("");
  renderer.setClearDepth(1);
  await draw("slope");
  camera.position.set(0, 0, 1000);
  camera.lookAt(0, 0, 0);
  await draw("flat");

  // A card 8 mm above the receiver casts a shadow onto the center pixel.
  // Magnify the same 26 cm patch at 3 m and 1 km. A distance-scaled normal
  // bias large enough to hide false self-intersections also misses the card.
  sun.position.set(5, 0, 1);
  sun.intensity = 12.2;
  const card = new T.Mesh(new T.PlaneGeometry(0.025, 0.16), new T.MeshBasicMaterial({ side: T.DoubleSide }));
  card.position.set(0.035, 0, 0.008);
  card.castShadow = true;
  scene.add(card);
  const ortho = new T.OrthographicCamera(-0.13 * aspect, 0.13 * aspect, 0.13, -0.13, 0.1, 30);
  ortho.coordinateSystem = T.WebGPUCoordinateSystem;
  ortho.updateProjectionMatrix();
  ortho.position.z = 3;
  await draw("ortho", ortho);
  for (const distance of [3, 100, 1000]) {
    camera.position.z = distance;
    camera.fov = 2 * Math.atan(0.13 / distance) * 180 / Math.PI;
    camera.updateProjectionMatrix();
    await draw(String(distance));
  }
  const temporal = createHybridPass(renderer, { ...settings, denoiser: "temporal", rayScale: 0.5 });
  await draw("", camera, temporal);
  await draw("temporal", camera, temporal);
  // Both entries share the reversed-depth prepass. The blocker must
  // survive when indirect light is traced in its own dispatch.
  const split = createHybridPass(renderer, { ...settings, diffuseSamples: 1, splitVisibility: true });
  await draw("split", camera, split);
  if (split.stats.visibilityPasses !== 2) throw Error("Expected split visibility");
  const manual = createHybridPass(renderer, { ...settings, normalBias: 0.02 });
  await draw("manual", camera, manual);
  await next();
  pass.dispose();
  temporal.dispose();
  split.dispose();
  manual.dispose();
  console.log("depth checks passed");
  __native.sys.exit(0);
}

main().catch(e => { console.error(e.stack); __native.sys.exit(1); });
