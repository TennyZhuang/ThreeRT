// One fixed scene, two competing sets of lights. Explicit cast flags on a
// separate pass are the reference for per-frame selection. Lights outside
// the budget stay on and keep illuminating the panel.
import * as T from "three/webgpu";
import { vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { exit(code: number): void; shot(path: string): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const renderer = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-3.2, 3.2, 2, -2, 0.1, 20);
  camera.position.z = 1;
  const mat = new T.MeshStandardNodeMaterial({ color: 0xe0e0e0, roughness: 1 });
  let builds = 0;
  mat.receivedShadowNode = (mask = vec3(1)) => {
    builds++;
    return mask.mul(vec3(0.91, 0.98, 0.86));
  };
  const panel = new T.Mesh(new T.PlaneGeometry(7, 5), mat);
  panel.receiveShadow = true;
  const blocker = new T.Mesh(new T.BoxGeometry(1.25, 1.7, 0.25), new T.MeshBasicMaterial());
  blocker.position.z = 2;
  blocker.castShadow = true;
  scene.add(panel, blocker);
  const lights = [0xff4719, 0x73aaff, 0xb2ff69, 0xff86bc, 0x44fffd].map((tint, j) => {
    const source = new T.PointLight(tint, 1, 22);
    source.position.set(3 * Math.cos(j * 1.26), 3 * Math.sin(j * 1.26), 6);
    scene.add(source);
    return source;
  });
  for (const budget of [1, 4]) {
    for (const reference of [false, true]) {
      const pass = createHybridPass(renderer, {
        shadows: true, maxShadowLights: budget, shadowSamples: 1,
        aoSamples: 0, diffuseSamples: 0, reflectionSamples: 0, rayScale: 1,
        denoiser: "off",
      });
      let first = 0;
      for (const step of [0, 1, 2]) {
        lights.forEach((light, j) => {
          const selected = (j + (step === 1 ? 1 : 0)) % lights.length < budget;
          light.intensity = selected ? 42 : 8;
          light.castShadow = !reference || selected;
        });
        for (let k = 0; k < 2; k++) {
          await next();
          pass.render(scene, camera);
        }
        const s = pass.stats;
        if (!s.active || s.lights !== budget || s.skippedMeshes) throw Error("Unexpected lighting " + JSON.stringify(s));
        if (!step) first = builds;
        if (!reference && (!first || builds !== first)) throw Error("Rebuilt shadow graph " + [budget, first, builds]);
        const name = "slots-" + budget + "-" + (reference ? "explicit" : "uniform") + "-" + step;
        __native.sys.shot(__THREERT_SHOT_DIR__ + "/" + name + ".png");
      }
      await next();
      pass.dispose();
    }
  }
  console.log("shadow slot checks passed");
  __native.sys.exit(0);
}
main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
