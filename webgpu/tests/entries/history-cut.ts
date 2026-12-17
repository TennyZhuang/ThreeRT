// Application-driven cuts use the bundled renderer without access to its pass.
import * as T from "three/webgpu";
import type { HybridStats } from "@threert/three/hybrid";

const renderer: T.WebGPURenderer & {
  resetHybridHistory?(): void;
  readonly hybridStats?: Readonly<HybridStats>;
} = new T.WebGPURenderer();
renderer.setSize(innerWidth, innerHeight, false);
await renderer.init();
renderer.resetHybridHistory?.();
if (renderer.hybridStats) throw Error("Reset created a pass before the first draw");
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(45,innerWidth/innerHeight,0.1,100);
camera.position.z = 3;
const wall = new T.Mesh(new T.PlaneGeometry(6,4),new T.MeshStandardMaterial());
wall.receiveShadow = wall.castShadow = true;
const sun = new T.DirectionalLight(0xffffff,1);
sun.position.set(1,1,3);
sun.castShadow = true;
scene.add(wall,sun);
let frame = 0;
await renderer.setAnimationLoop(() => {
  if (frame === 3) renderer.resetHybridHistory?.();
  renderer.render(scene,camera);
  const stats = renderer.hybridStats;
  if (!stats?.active || stats.historyFrames !== frame%3 + 1 ||
      (frame && (stats.tlasBuilt || stats.blasBuilds || stats.tlasRefit))) {
    throw Error("Unexpected cut state on frame " + frame + " " + JSON.stringify(stats));
  }
  if (++frame === 6) console.log("entry history cut passed");
});
