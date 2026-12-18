// Two emitters sit behind an orthographic camera. At the centre of the
// mirror the geometric normal sees neither. A tilted normal picks just one.
import * as T from "three/webgpu";
import { positionWorld, uniform, vec3 } from "three/tsl";
import { enableHybridRayTracing } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(path: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const renderer = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const camera = new T.OrthographicCamera(-3.2, 3.2, 2, -2, 0.1, 20);
  camera.position.z = 2;
  const scene = new T.Scene();
  const tilt = uniform(0.32);
  const surface = new T.MeshStandardNodeMaterial({ roughness: 0.02, metalness: 1 });
  const mirror = new T.Mesh(new T.PlaneGeometry(8, 8), surface);
  mirror.receiveShadow = true;
  scene.add(mirror);
  for (const side of [-1, 1]) {
    const emitter = new T.Mesh(new T.PlaneGeometry(2, 2),
      new T.MeshBasicMaterial({ color: side > 0 ? 0x00ffff : 0xff0000, side: T.DoubleSide }));
    emitter.position.set(side * 2.85, 0, 4);
    scene.add(emitter);
  }
  const key = new T.DirectionalLight(0xffffff, 0.01);
  key.position.set(1, 1, 3);
  key.castShadow = true;
  scene.add(key);

  for (const temporal of [false, true]) {
    surface.userData.threeRTReflectionNormal = false;
    surface.normalNode = vec3(tilt, 0, 1).normalize();
    surface.normalMap = null;
    surface.needsUpdate = true;
    tilt.value = 0.32;
    const rt = enableHybridRayTracing(renderer, {
      denoiser: temporal ? "temporal" : "off", splitVisibility: temporal, rayScale: 1,
      reflectionSamples: 1, diffuseSamples: temporal ? 1 : 0, diffuseBounces: 1, aoSamples: 0,
      diagnostics: true,
    });
    async function draw(name?: string) {
      await next();
      renderer.render(scene, camera);
      if (!rt.stats.active) throw Error(JSON.stringify(rt.stats));
      if (name) __native.sys.shot(__THREERT_SHOT_DIR__ + "/normal-" + Number(temporal) + "-" + name + ".png");
    }
    await draw("off");
    surface.userData.threeRTReflectionNormal = true;
    surface.receivedShadowPositionNode = positionWorld;
    await renderer.compileAsync(scene, camera);
    await draw("right");
    for (let i = 0; i < 5; i++) await draw();
    tilt.value = -0.32;
    await draw("left");
    if (rt.stats.blasBuilds || rt.stats.blasRefits) throw Error("a changed normal rebuilt geometry");
    surface.receivedShadowPositionNode = null;
    surface.userData.threeRTReflectionNormal = false;
    await draw("restored");
    const map = new T.DataTexture(new Uint8Array([166, 128, 249, 255]), 1, 1);
    map.needsUpdate = true;
    surface.normalNode = null;
    surface.normalMap = map;
    surface.normalScale.set(1, 1);
    surface.needsUpdate = true;
    surface.userData.threeRTReflectionNormal = true;
    await draw("texture");
    surface.normalScale.set(-1, 1);
    await draw("flipped");
    map.dispose();
    rt.dispose();
    await next();
  }
  console.log("reflection normal checks passed");
  __native.sys.exit(0);
}
main().catch(error => { console.error(error, error.stack); __native.sys.exit(1); });
