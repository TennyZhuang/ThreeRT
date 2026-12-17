// A camera-invisible proxy belongs to one light at a time. Place the same
// proxy between a mirror and its reflected receiver to check secondary rays.
import * as T from "three/webgpu";
import { lights, uv } from "three/tsl";
import { enableHybridRayTracing } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(path: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const r = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  r.setSize(innerWidth, innerHeight, false);
  await r.init();
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-3, 3, 2, -2, 0.1, 20);
  camera.position.z = 2;
  const receiver = new T.Mesh(new T.PlaneGeometry(8, 6), new T.MeshStandardNodeMaterial({ roughness: 1 }));
  receiver.receiveShadow = true;
  const mask = new T.MeshBasicNodeMaterial({ color: 0, side: T.DoubleSide, alphaTest: 0.5 });
  mask.opacityNode = uv().x;
  const proxy = new T.Mesh(new T.PlaneGeometry(4, 3), mask);
  proxy.name = "proxy";
  proxy.layers.set(1);
  proxy.position.z = 1;
  proxy.castShadow = true;
  const lamps = [0xff0000, 0x00ff00, 0x0000ff].map(color => {
    const lamp = new T.DirectionalLight(color, 2);
    lamp.position.set(0, 0, 10);
    lamp.castShadow = true;
    return lamp;
  });
  lamps[0].shadow.camera.layers.set(1);
  lamps[1].shadow.camera.layers.set(2);
  // Proxies can occur before the lights in traversal order.
  scene.add(proxy, receiver, ...lamps);
  const rt = enableHybridRayTracing(r, {
    reflectionSamples: 1,
    aoSamples: 0,
    rayScale: 1,
    lightRadius: 0,
    reflectionMode: "hardware",
    denoiser: "off",
    diagnostics: true,
  });
  const shot = async (name: string, shadowOnly = true) => {
    await next();
    r.render(scene, camera);
    const found = rt.diagnostics?.draws.some(d => d.object === "proxy" && d.role === "shadow");
    if (!rt.stats.active || rt.stats.lights !== 3 || found !== shadowOnly) {
      throw Error(name + " " + JSON.stringify(rt.diagnostics));
    }
    __native.sys.shot(__THREERT_SHOT_DIR__ + "/layers-" + name + ".png");
  };
  await r.compileAsync(scene, camera);
  await shot("red");
  proxy.layers.set(2);
  await shot("green");
  proxy.layers.enable(1);
  await shot("both");
  proxy.layers.set(3);
  await shot("none", false);
  // A default shadow camera inherits the view's extra layers. Keep the
  // contributing mesh behind the eye so only its shadow is visible.
  camera.layers.enable(3);
  proxy.position.z = 4;
  await shot("blue", false);
  camera.layers.disable(3);
  const mirror = new T.Mesh(receiver.geometry, new T.MeshStandardNodeMaterial({ metalness: 1, roughness: 0.025 }));
  mirror.material.lightsNode = lights([]);
  scene.add(mirror);
  receiver.rotation.y = Math.PI;
  receiver.position.z = 6;
  receiver.material.lightsNode = lights([...lamps].reverse());
  receiver.material.needsUpdate = true;
  for (const lamp of lamps) lamp.position.z = -10;
  proxy.layers.set(1);
  await shot("mirror");
  // A fourth distinct shadow camera cannot be represented by the three
  // available TLAS bits. Avoid applying another light's shadow.
  const extra = new T.DirectionalLight();
  extra.castShadow = true;
  extra.shadow.camera.layers.set(4);
  scene.add(extra);
  await next();
  r.render(scene, camera);
  if (rt.stats.active || rt.stats.rasterReason !== "shadow-layers") throw Error("shadow layer limit");
  rt.dispose();
  console.log("shadow layer checks passed");
  __native.sys.exit(0);
}
main().catch(e => {
  console.error(String(e), e.stack);
  __native.sys.exit(1);
});
