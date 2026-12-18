// The camera sees a white receiver. A large red panel *behind the camera*
// blocks its sky. Red can only reach the receiver via a second segment
// from that panel to the sky. No analytic or ambient illumination.
import * as T from "three/webgpu";
import { Fn, vec3 } from "three/tsl";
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
      splitVisibility: diffuseBounces === 2,
    });
    async function shot(label: string, age: number) {
      await next();
      pass.render(scene, camera);
      const { active, tracedSky, historyFrames, blasBuilds } = pass.stats;
      if (!active || !tracedSky || historyFrames !== age || pass.stats.diffuseBounces !== diffuseBounces ||
          pass.stats.visibilityPasses !== (diffuseBounces === 2 ? 2 : 1) ||
          ((label.includes("tint") || label === "night" || label.startsWith("emission") || label.startsWith("lamp")) &&
           (blasBuilds !== 0 || pass.stats.tlasBuilt))) throw Error(JSON.stringify(pass.stats));
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/diffuse-" + label + ".png");
    }
    if (diffuseBounces === 1) {
      panel.visible = false;
      await shot("sky", 1);
      scene.userData.threeRTEnvironmentTint = new T.Color(0,0.25,1);
      await shot("tinted", 1);
      scene.userData.threeRTEnvironmentTint.b = 0.98;
      await shot("tinted-fade", 2);
      delete scene.userData.threeRTEnvironmentTint;
      await shot("untinted", 1);
      panel.visible = true;
      pass.resetHistory();
      await shot("blocked", 1);
    } else {
      await shot("red", 1);
      scene.userData.threeRTEnvironmentTint = new T.Color(0,1,1);
      await shot("tinted-return", 1);
      delete scene.userData.threeRTEnvironmentTint;
      await shot("untinted-return", 1);
      scene.environmentIntensity = 0.99;
      await shot("fade", 2);
      scene.environmentIntensity = 0;
      await shot("night", 1);
      // Only the panel behind the camera changes. The screen should see
      // the new color immediately, including on the frame it goes dark.
      panel.material.emissive.setRGB(1, 0, 0);
      await shot("emission-on", 1);
      panel.material.emissiveIntensity = 0.99;
      await shot("emission-fade", 2);
      panel.material.emissive.setRGB(0, 0, 1);
      await shot("emission-blue", 1);
      pass.resetHistory();
      await shot("emission-control", 1);
      panel.material.emissiveIntensity = 0;
      await shot("emission-off", 1);
      scene.environmentIntensity = 1;
      await shot("return", 1);
      // An unshadowed lamp behind the receiver lights the panel. It
      // occupies no primary shadow slot and keeps the same RGB power.
      const lamp = new T.PointLight(0xffffff, 128, 12);
      lamp.position.z = -1;
      scene.environmentIntensity = 0;
      scene.add(lamp);
      await shot("lamp-on", 1);
      lamp.position.x += 0.02;
      await shot("lamp-slow", 2);
      lamp.position.x = 10;
      await shot("lamp-moved", 1);
      pass.resetHistory();
      await shot("lamp-control", 1);
      lamp.distance = 1;
      await shot("lamp-short", 1);
      scene.remove(lamp);
    }
    await next();
    pass.dispose();
  }
  // Reuse the same receiver to count the work scheduled for a moving
  // floodlight. A custom receive hook must still get the complete mask.
  scene.environment = null;
  panel.visible = false;
  screen.castShadow = screen.receiveShadow = true;
  const spot = new T.SpotLight(0xffffff, 0, 8, 0.6);
  spot.position.z = 3;
  spot.castShadow = true;
  scene.add(spot, spot.target);
  const shadows = createHybridPass(r, { shadowSamples: 2, aoSamples: 0, samplingCounters: true, denoiser: "off" });
  async function queries(label: string, expected: "none" | "some" | "all") {
    await next();
    shadows.render(scene, camera);
    const c = await shadows.readSamplingCounters();
    if (!c?.receivers || shadows.stats.lights !== 1) throw Error(label + " " + JSON.stringify(shadows.stats));
    const actual = !c.shadowRays ? "none" : c.shadowRays === c.receivers * 2 ? "all" : "some";
    if (actual !== expected) throw Error(label + " " + JSON.stringify(c));
  }
  await queries("disabled", "none");
  spot.intensity = 8;
  spot.distance = 2;
  await queries("out of range", "none");
  spot.distance = 8;
  spot.target.position.z = 6;
  await queries("behind spot", "none");
  spot.target.position.z = 0;
  spot.angle = 0.14;
  await queries("narrow cone", "some");
  spot.angle = 1;
  await queries("full cone", "all");
  spot.intensity = 0;
  const custom = new T.MeshStandardNodeMaterial();
  custom.receivedShadowNode = Fn(() => vec3(1));
  (screen as T.Mesh).material = custom;
  await queries("custom mask", "all");
  await next();
  shadows.dispose();
  r.dispose();
  console.log("diffuse path checks passed");
  __native.sys.exit(0);
}

main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
