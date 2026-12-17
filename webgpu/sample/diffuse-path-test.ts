// The camera sees a white receiver. A large red panel *behind the camera*
// blocks its sky. Red can only reach the receiver via a second segment
// from that panel to the sky. No analytic or ambient illumination.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(path: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const r = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  r.setSize(innerWidth, innerHeight, false);
  await r.init();
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-2, 2, 1.25, -1.25, 0.1, 150);
  camera.position.z = 1;
  const sky = new T.DataTexture(new Uint8Array(64 * 32 * 4).fill(255), 64, 32);
  sky.mapping = T.EquirectangularReflectionMapping;
  sky.minFilter = sky.magFilter = T.LinearFilter;
  sky.needsUpdate = true;
  scene.environment = sky;
  const screen = new T.Mesh(new T.PlaneGeometry(4.2, 2.7), new T.MeshStandardMaterial({ roughness: 1 }));
  const panel = new T.Mesh(new T.PlaneGeometry(120, 120),
    new T.MeshStandardMaterial({ color: 0xff0000, roughness: 1, side: T.DoubleSide }));
  panel.position.z = 3;
  panel.rotation.y = Math.PI;
  scene.add(screen, panel);

  for (const diffuseBounces of [1, 2] as const) {
    const pass = createHybridPass(r, {
      diffuseSamples: 4, diffuseBounces, aoSamples: 0, reflectionSamples: 0,
      raySampling: "sobol", denoiser: "temporal", rayScale: 0.5,
    });
    async function shot(label: string, age: number) {
      await next();
      pass.render(scene, camera);
      const { active, tracedSky, historyFrames, blasBuilds } = pass.stats;
      if (!active || !tracedSky || historyFrames !== age || pass.stats.diffuseBounces !== diffuseBounces ||
          (label === "night" && blasBuilds !== 0)) throw Error(JSON.stringify(pass.stats));
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/diffuse-" + label + ".png");
    }
    if (diffuseBounces === 1) {
      panel.visible = false;
      await shot("sky", 1);
      panel.visible = true;
      pass.resetHistory();
      await shot("blocked", 1);
    } else {
      await shot("red", 1);
      scene.environmentIntensity = 0.99;
      await shot("fade", 2);
      scene.environmentIntensity = 0;
      await shot("night", 1);
      scene.environmentIntensity = 1;
      await shot("return", 1);
    }
    await next();
    pass.dispose();
  }
  r.dispose();
  console.log("diffuse path checks passed");
  __native.sys.exit(0);
}

main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
