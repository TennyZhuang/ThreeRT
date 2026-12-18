// The camera only sees a silver floor. A red card outside the view can
// receive sky light through a second ray, unless the black roof blocks it.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { shot(path: string): void; exit(code: number): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function main() {
  const renderer = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(10,innerWidth/innerHeight,0.1,50);
  camera.position.set(0,4,4);
  camera.lookAt(0,0,0);
  const data = new Uint8Array(64*32*4).fill(108);
  for (let i=3; i<data.length; i+=4) data[i] = 255;
  const sky = new T.DataTexture(data,64,32);
  sky.mapping = T.EquirectangularReflectionMapping;
  sky.minFilter = sky.magFilter = T.LinearFilter;
  sky.needsUpdate = true;
  scene.environment = sky;

  const floor = new T.Mesh(new T.PlaneGeometry(3.5,2.6),
    new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.06, metalness: 1 }));
  floor.rotation.x = -Math.PI/2;
  const card = new T.Mesh(new T.PlaneGeometry(6,4),
    new T.MeshStandardMaterial({ color: 0xf05426, roughness: 0.95, side: T.DoubleSide }));
  card.position.set(0,2.5,-2.5);
  const roof = new T.Mesh(new T.PlaneGeometry(12,12),
    new T.MeshBasicMaterial({ color: 0, side: T.DoubleSide }));
  roof.rotation.x = Math.PI/2;
  roof.position.set(0,4.6,0);
  roof.visible = false;
  for (const mesh of [floor,card,roof]) {
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }

  for (const [diffuseBounces,reflectionBounces] of [[2,1],[1,2],[2,2]] as const) {
    const pass = createHybridPass(renderer,{diffuseSamples:1,diffuseBounces,reflectionSamples:8,
      reflectionBounces,aoSamples:0,raySampling:"sobol",denoiser:"temporal",rayScale:0.5});
    async function capture(name: string) {
      pass.resetHistory();
      for (let i=0;i<5;i++) {
        await next();
        pass.render(scene,camera);
        if (!pass.stats.active || !pass.stats.tracedSky) throw Error(JSON.stringify(pass.stats));
      }
      __native.sys.shot(__THREERT_SHOT_DIR__ + "/reflected-" + name + ".png");
      await next();
    }
    await capture("budget-" + diffuseBounces + reflectionBounces);
    if (diffuseBounces === 2 && reflectionBounces === 2) {
      card.material.metalness = 1;
      card.material.roughness = 0.3;
      await capture("metal");
      roof.visible = true;
      await capture("sheltered");
      roof.visible = false;
      scene.environmentIntensity = 0.04;
      await capture("dim");
      scene.environmentIntensity = 1;
      await capture("restored");
    }
    pass.dispose();
  }
  console.log("reflected light checks passed");
  __native.sys.exit(0);
}
main().catch(e => { console.error(String(e), e.stack); __native.sys.exit(1); });
