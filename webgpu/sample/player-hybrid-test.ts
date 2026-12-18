// Exercise the same global THREE constructor the desktop and phone
// players install, including the host switch and an explicit lighting cut.
import type * as T from "three/webgpu";
import type { HybridStats } from "@threert/three/hybrid";

declare const __native: { sys: { exit(code: number): void } };

async function main() {
  const host = globalThis as unknown as {
    __boot?: unknown;
    __threeRTHybrid: { enabled: boolean };
    THREE: typeof T;
  };
  host.__boot = { game: { hybrid: { maxShadowLights: 11, shadowSamples: 1, diffuseSamples: 0,
    reflectionSamples: 0, aoSamples: 0, denoiser: "temporal" } } };
  await import("../../android/runtime/three-hybrid.ts");
  delete host.__boot;
  const three = host.THREE;
  const renderer = new three.WebGPURenderer() as T.WebGPURenderer & {
    getHybridShadowLimit(): number;
    resetHybridHistory(): void;
    readonly hybridStats: HybridStats;
  };
  if (renderer.getHybridShadowLimit() !== 0) throw Error("budget before init");
  renderer.resetHybridHistory();
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const limit = renderer.getHybridShadowLimit();
  host.__threeRTHybrid.enabled = false;
  if (renderer.getHybridShadowLimit() !== 0) throw Error("budget while disabled");
  host.__threeRTHybrid.enabled = true;
  if (renderer.getHybridShadowLimit() !== limit) throw Error("budget after re-enable");

  if (limit) {
    const scene = new three.Scene();
    const camera = new three.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 20);
    camera.position.z = 4;
    const mesh = new three.Mesh(new three.BoxGeometry(), new three.MeshStandardMaterial());
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    for (let i = 0; i < limit; i++) {
      const lamp = new three.PointLight(0xffffff, 1, 8);
      lamp.position.set(i / limit, 1, 2);
      lamp.castShadow = true;
      scene.add(lamp);
    }
    for (const age of [1, 2, 1]) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (age === 1) renderer.resetHybridHistory();
      renderer.render(scene, camera);
      const s = renderer.hybridStats;
      if (!s.active || s.lights !== limit || s.historyFrames !== age) throw Error(JSON.stringify(s));
    }
  }
  renderer.dispose();
  if (renderer.getHybridShadowLimit() !== 0) throw Error("budget after disposal");
  console.log("player shadow limit", limit);
  __native.sys.exit(0);
}
main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
