// Native regression for the irradiance table, including the split trace group.
import * as THREE from "three/webgpu";
import { createHybridPass, type HybridOptions } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { exit(code: number): void; shot(path: string): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const shot = (name: string) => __native.sys.shot(__THREERT_SHOT_DIR__ + "/irradiance-" + name + ".png");

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function main() {
  const renderer = new THREE.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.1, 60);
  camera.position.set(0, 1.5, 6.5);
  camera.lookAt(0, -0.35, 0);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(32, 26),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.74 })
  );
  plane.rotation.x = -Math.PI / 2;
  // This panel is entirely above the camera. With no direct lighting, the
  // only colour on the receiver is the one-bounce estimate of its emission.
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshBasicMaterial({ color: 0xff8020 }));
  panel.rotation.x = Math.PI / 2;
  panel.position.y = 4;
  const fill = new THREE.AmbientLight(0xffffff, 0);
  scene.add(plane, panel, fill);

  function setup(settings: HybridOptions = {}) {
    const pass = createHybridPass(renderer, {
      shadows: false,
      aoSamples: 0,
      diffuseSamples: 3,
      reflectionSamples: 0,
      rayScale: 0.5,
      denoiser: "temporal",
      raySampling: "adaptive",
      samplingCounters: true,
      radianceCache: true,
      ...settings,
    });
    async function draw(view: THREE.Camera = camera) {
      await next();
      pass.render(scene, view);
      check(pass.stats.active, "tracing inactive " + pass.stats.rasterReason);
      const c = await pass.readSamplingCounters();
      check(
        c && c.receivers && c.diffuseRays <= c.diffuseLimit && c.reflectionSamples <= c.reflectionLimit,
        "sample counts"
      );
      if (pass.stats.radianceCache) {
        check(c.cacheHits + c.cacheMisses === c.receivers && c.cacheReuses <= c.cacheHits, "duplicate lookup");
        check(c.cacheUpdates <= c.receivers - c.cacheReuses, "reused irradiance trained itself");
      } else {
        check(!c.cacheHits && !c.cacheMisses && !c.cacheUpdates && !c.cacheReuses, "inactive cache accessed");
      }
      return c;
    }
    async function cold(view?: THREE.Camera) {
      const c = await draw(view);
      check(
        pass.stats.radianceCache &&
          !c.cacheHits &&
          !c.cacheReuses &&
          c.cacheUpdates > 0 &&
          c.diffuseRays === c.diffuseLimit &&
          c.reflectionSamples === c.reflectionLimit,
        "stale cache " + JSON.stringify(c)
      );
    }
    async function warm() {
      for (let i = 0; i < 9; i++) await draw();
      const c = await draw();
      console.log("irradiance warm", JSON.stringify(c));
      check(
        c.cacheReuses > 0.1 * c.receivers && c.cacheUpdates > 0 && c.diffuseRays < c.diffuseLimit,
        "cache never converged"
      );
    }
    return { pass, draw, cold, warm };
  }

  const ordinary = setup({ radianceCache: false });
  await ordinary.draw();
  shot("reference");
  for (let i = 0; i < 10; i++) await ordinary.draw();
  shot("ordinary");
  ordinary.pass.dispose();
  const dense = setup({ radianceCache: false, raySampling: "sobol", diffuseSamples: 32, rayScale: 1 });
  for (let i = 0; i < 5; i++) await dense.draw();
  shot("dense");
  dense.pass.dispose();
  const a = setup();
  await a.pass.compileAsync(scene, camera);
  await a.cold();
  shot("cold");
  await a.warm();
  shot("warm");
  camera.position.x += 0.03;
  const moving = await a.draw();
  check(moving.cacheHits > 0, "pan discarded the world cache");
  camera.position.x = 0;
  a.pass.resetHistory();
  await a.cold();
  shot("reset");
  await a.warm();
  plane.material.color.setRGB(0.25, 0.8, 1);
  await a.cold();
  await a.warm();
  fill.intensity = 0.5;
  await a.cold();
  fill.intensity = 0;
  plane.material.color.setRGB(1, 1, 1);
  await a.warm();
  await a.cold(camera.clone());
  renderer.setSize(innerWidth - 2, innerHeight - 2, false);
  await a.cold();
  renderer.setSize(innerWidth, innerHeight, false);
  await a.cold();
  await a.warm();
  panel.visible = false;
  for (let i = 1; i <= 16; i++) {
    await a.draw();
    if (i === 3 || i === 8) shot("fade-" + i);
  }
  shot("gone");
  const dark = await a.draw();
  check(dark.cacheReuses > 0.25 * dark.receivers, "stable dark cells never became reusable");
  panel.visible = true;
  for (let i = 1; i <= 8; i++) {
    await a.draw();
    if (i === 1) shot("relit-1");
  }
  shot("relit");
  a.pass.dispose();

  const split = setup({ splitVisibility: true });
  await split.cold();
  check(split.pass.stats.visibilityPasses === 2, "missing split pass");
  shot("split");
  await split.warm();
  split.pass.dispose();

  // Reflection work is independent of cache trust. Zero response applies
  // to plain fully rough materials. A map can still make the same surface glossy.
  plane.material.roughness = 1;
  const specularOnly = setup({ radianceCache: false, diffuseSamples: 0, reflectionSamples: 4 });
  const plain = await specularOnly.draw();
  check(plain.reflectionBypasses === plain.receivers && !plain.reflectionSamples, "bypass depends on diffuse cache");
  specularOnly.pass.dispose();
  const budget = setup({ reflectionSamples: 4, splitVisibility: true });
  const matte = await budget.draw();
  check(matte.reflectionBypasses === matte.receivers && !matte.reflectionSamples, "unused rays on a matte surface");
  const roughnessMap = new THREE.DataTexture(new Uint8Array([0, 45, 0, 255]), 1, 1);
  roughnessMap.needsUpdate = true;
  plane.material.roughnessMap = roughnessMap;
  plane.material.needsUpdate = true;
  await budget.cold();
  const mapped = await budget.draw();
  check(mapped.reflectionSamples >= mapped.receivers && !mapped.reflectionBypasses, "dropped mapped reflections");
  plane.material.roughnessMap = null;
  plane.material.roughness = 0.02;
  plane.material.needsUpdate = true;
  await budget.cold();
  const mirror = await budget.draw();
  check(mirror.singleReflection > 0.8 * mirror.receivers, "mirror budget changed");
  budget.pass.dispose();
  roughnessMap.dispose();
  plane.material.roughness = 0.74;
  for (const raySampling of ["fixed", "sobol"] as const) {
    const full = setup({ raySampling, rayScale: 1, reflectionSamples: 2 });
    await full.cold();
    await full.warm();
    const c = await full.draw();
    check(c.reflectionSamples === c.reflectionLimit, "diffuse cache changed fixed reflection budgets");
    full.pass.dispose();
  }
  for (const reflectionMode of ["hit-reuse", "screen-first"] as const) {
    const b = setup({ reflectionMode, reflectionSamples: 2, splitVisibility: true });
    await b.cold();
    await b.warm();
    check(b.pass.stats.reflectionMode === reflectionMode, "cache changed the reflection mode");
    b.pass.dispose();
  }
  for (const options of [{ diffuseSamples: 0, reflectionSamples: 1 }, { denoiser: "spatial" }] as const) {
    const b = setup(options);
    await b.draw();
    check(
      b.pass.stats.radianceCacheReason === ("denoiser" in options ? "temporal-required" : "no-diffuse"),
      "fallback"
    );
    b.pass.dispose();
  }
  console.log("irradiance checks passed");
  __native.sys.exit(0);
}
main().catch(error => {
  console.error(String(error), error.stack);
  __native.sys.exit(1);
});
