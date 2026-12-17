import * as THREE from "three/webgpu";
import { texture } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { initializeRayScale, lightingOptions } from "../entry/lighting.ts";
import { createHybridPass } from "@threert/three/hybrid";
import { createRenderer, createStudio } from "./studio.ts";
import { circuit } from "./demos/circuit.ts";
import { gallery } from "./demos/gallery.ts";
import { orrery } from "./demos/orrery.ts";
import { kaleido } from "./demos/kaleido.ts";
import type { Demo } from "./demos/kit.ts";

type SceneName = "circuit" | "gallery" | "kaleido" | "studio" | "orrery";
declare const __native: { sys: {
  mode: "raster" | "maps" | "shadows" | "ao" | "visibility" | "hybrid" | "reflection" | "indirect";
  scene: SceneName; live: number; input: number; duration?: number; at?: number;
  bounces?: 1 | 2 | 3 | 4; balanced: number; merged: number;
  raySampling: string; samplingCounters?: number;
  reflectionMode: string; reflectionCounters?: number;
  frames: number; interactive: number; polished: number; paused?: number; sequence?: string;
  shot(path: string): void; exit(code?: number): void;
} };

const { sys } = __native;
initializeRayScale();
const loop = !!sys.interactive || !!sys.sequence || (sys.frames !== 4 && sys.duration !== 0);

async function studio(renderer: THREE.WebGPURenderer): Promise<Demo> {
  const { scene, camera, knot, floor, key, rim } = await createStudio(renderer);
  key.castShadow = rim.castShadow = true;
  knot.castShadow = knot.receiveShadow = floor.receiveShadow = true;
  // Keep the full rotation above the plane. The four-frame reference keeps
  // scene.ts's exact pose and framing for pixel comparisons.
  if (loop) knot.position.y = 1.82;
  let polished: boolean | undefined;
  return {
    scene, camera, exposure: 1.1, bloom: 0, lightRadius: 0.09, aoRadius: 1.6, duration: 8, still: 0,
    update(t) {
      if (!!sys.polished !== polished) {
        polished = !!sys.polished;
        floor.material.roughness = polished ? 0.09 : 0.72;
        floor.material.metalness = polished ? 0.12 : 0.08;
        camera.position.set(0, polished ? 1.4 : 2.1, polished ? (loop ? 8.9 : 7.9) : (loop ? 7.5 : 6.4));
        camera.lookAt(0, polished ? (loop ? 0.86 : 0.72) : (loop ? 1.5 : 1.35), 0);
      }
      const phase = t * Math.PI / 4;
      knot.rotation.y = 0.9 + phase;
      knot.rotation.x = 0.4 + 0.25 * Math.sin(phase);
    },
  };
}

// Apply exactly the same HDR pipeline to the raster and traced draws.
function postProcessing(renderer: THREE.WebGPURenderer) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const hdr = new THREE.RenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const image = texture(hdr.texture);
  const glow = bloom(image, 0.33, 0.39, 1.1);
  const pipeline = new THREE.RenderPipeline(renderer, image.add(glow));
  return { hdr, glow, pipeline };
}

function lighting(renderer: THREE.WebGPURenderer, demo: Demo) {
  return createHybridPass(renderer, lightingOptions(demo, demo.reflectionBounces));
}

async function main() {
  const renderer = await createRenderer();
  const demos = new Map<SceneName, Demo>();
  if (sys.interactive || sys.scene === "circuit") demos.set("circuit", circuit(!!sys.merged));
  if (sys.interactive || sys.scene === "gallery") demos.set("gallery", await gallery());
  if (sys.interactive || sys.scene === "kaleido") demos.set("kaleido", kaleido());
  if (sys.interactive || sys.scene === "orrery") demos.set("orrery", orrery());
  if (sys.interactive || sys.scene === "studio") demos.set("studio", await studio(renderer));

  let frame = 0, lastTime = 0, elapsed = 0;
  let demo: Demo;
  let balanced: number, reflectionMode: string, raySampling: string;
  let hybrid: ReturnType<typeof lighting>;
  let post: ReturnType<typeof postProcessing> | undefined;
  if (sys.interactive) window.addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight, false);
    for (const { camera } of demos.values()) {
      camera.aspect = innerWidth / innerHeight;
      camera.updateProjectionMatrix();
    }
    if (post) {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      post.hdr.setSize(size.x, size.y);
    }
  });
  const step = async (now: number) => {
    try {
      if (!demo || demos.get(sys.scene) !== demo || balanced !== sys.balanced || raySampling !== sys.raySampling || reflectionMode !== sys.reflectionMode) {
        hybrid?.dispose();
        if (demos.get(sys.scene) !== demo) lastTime = elapsed = 0;
        balanced = sys.balanced;
        raySampling = sys.raySampling;
        reflectionMode = sys.reflectionMode;
        demo = demos.get(sys.scene)!;
        if (!demo) throw new Error("Scene unavailable: " + sys.scene);
        renderer.toneMappingExposure = demo.exposure;
        hybrid = lighting(renderer, demo);
        if (!hybrid.available) console.warn("Ray queries unavailable. Using the original WebGPURenderer.");
      }
      const duration = sys.duration ?? demo.duration;
      const dt = sys.interactive ? (lastTime && !sys.paused ? Math.min(now - lastTime, 100) / 1000 : 0) : duration / sys.frames;
      lastTime = sys.paused ? 0 : now;
      if (sys.interactive) elapsed += dt;
      else elapsed = loop ? frame * dt : demo.still;
      demo.update((sys.at ?? 0) + (sys.at !== undefined && !loop ? 0 : elapsed), dt, sys.input || 0);

      renderer.shadowMap.enabled = sys.mode === "maps";
      hybrid.enabled = sys.mode !== "raster" && sys.mode !== "maps";
      if (demo.bloom) {
        post ??= postProcessing(renderer);
        post.glow.strength.value = demo.bloom;
        renderer.setRenderTarget(post.hdr);
      }
      hybrid.render(demo.scene, demo.camera);
      if (demo.bloom && post) {
        renderer.setRenderTarget(null);
        post.pipeline.render();
      }
      if (frame < 2 || frame === sys.frames - 1) console.log("hybrid", JSON.stringify(hybrid.stats));
      if (sys.sequence) sys.shot(sys.sequence + "/" + String(frame).padStart(5, "0") + ".png");
      if (sys.samplingCounters && !sys.interactive) {
        console.log("sampling-counters", JSON.stringify(await hybrid.readSamplingCounters()));
      }
      if (sys.reflectionCounters && !sys.interactive) {
        console.log("reflection-counters", JSON.stringify(await hybrid.readReflectionCounters()));
      }
      frame++;
      if (!sys.interactive && frame >= sys.frames) {
        hybrid.dispose();
        sys.exit(0);
        return;
      }
      requestAnimationFrame(step);
    } catch (err) {
      console.error("hybrid frame failed:", err, (err as Error).stack);
      sys.exit(1);
    }
  };
  requestAnimationFrame(step);
}

main().catch((err) => {
  console.error("hybrid sample failed:", err, err.stack);
  sys.exit(1);
});
