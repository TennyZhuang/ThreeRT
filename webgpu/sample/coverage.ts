// Isolate the visibility limit of a *current-view* SSR pass. Only the warm
// ring changes. No secondary capture or temporal history can supply its color.
import * as THREE from "three/webgpu";
import { metalness, mrt, normalView, output, pass, roughness, sample, vec4 } from "three/tsl";
import { ssr } from "three/addons/tsl/display/SSRNode.js";
import { createHybridPass } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_CAPTURE_REUSE__: boolean;
declare const __THREERT_SHOT_DIR__: string;
declare const __THREERT_POSES__: [string, number][];
declare const __native: { sys: { exit(code: number): void; shot(path: string): void } };

async function main() {
  const renderer = new THREE.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  await renderer.init();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x131b2d);
  const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.1, 45);
  camera.position.set(0, 1.45, 6.75);
  camera.lookAt(0, -0.35, 0);
  scene.add(new THREE.HemisphereLight(0xcce2ff, 0x373a58, 0.86));
  const key = new THREE.DirectionalLight(0xe3f4ff, 1.55);
  key.position.set(-4, 6, 2);
  scene.add(key);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(28, 24),
    new THREE.MeshStandardMaterial({ color: 0xb0bfd5, metalness: 0.94, roughness: 0.045 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const wall = new THREE.MeshStandardMaterial({ color: 0x263148 });
  const edge = new THREE.MeshStandardMaterial({ color: 0x495873, emissive: 0x223452 });
  const unit = new THREE.BoxGeometry();
  function block(x: number, y: number, z: number, w: number, h: number, d: number, mat: THREE.Material) {
    const mesh = new THREE.Mesh(unit, mat);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    scene.add(mesh);
  }
  block(0, 4, -5.45, 24, 8, 0.3, wall);
  block(0, 0.11, -5.18, 24, 0.04, 0.1, edge);
  for (let i = -14; i <= 14; i++) {
    block(i * 0.72, 4, -5.14, 0.08, 8, 0.32, wall);
    if (Math.abs(i) > 6) block(i * 0.72 + 0.07, 4, -5.14, 0.014, 8, 0.30, edge);
  }
  function ring(x: number, color: number) {
    const group = new THREE.Group();
    const neon = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: 2 });
    group.add(new THREE.Mesh(new THREE.TorusGeometry(0.585, 0.09, 16, 96), neon));
    for (let i = 0; i < 3; i++) {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(0.40, 0.018, 8, 38, Math.PI * 0.54), neon);
      arc.rotation.z = Math.PI / 6 + i * 2 * Math.PI / 3;
      group.add(arc);
    }
    group.position.set(x, 1.19, -1);
    scene.add(group);
    return group;
  }
  ring(-1.62, 0x00c3ff);
  const warm = ring(1.62, 0xff5b05);

  const beauty = pass(scene, camera);
  beauty.setMRT(mrt({ output, normal: normalView, surface: vec4(metalness, roughness, 0, 1) }));
  const color = beauty.getTextureNode("output");
  const surface = beauty.getTextureNode("surface");
  const normals = beauty.getTextureNode("normal");
  const reflections = ssr(color, beauty.getTextureNode("depth"), sample(uv => normals.sample(uv).xyz),
    { camera, metalnessNode: surface.r, roughnessNode: surface.g, binaryRefine: true });
  reflections.maxDistance.value = 28;
  reflections.thickness.value = 0.025;
  reflections.quality.value = 1;
  const pipeline = new THREE.RenderPipeline(renderer, color.add(reflections.rgb));
  const lighting = { shadows: false, aoRadius: 0, reflectionSamples: 48 };
  const traced = createHybridPass(renderer, lighting);
  const extra = typeof __THREERT_CAPTURE_REUSE__ !== "undefined" && __THREERT_CAPTURE_REUSE__ ?
    (["screen-first", "hit-reuse"] as const).map(reflectionMode =>
      createHybridPass(renderer, { ...lighting, reflectionMode })) : [];
  if (!traced.available) throw new Error("Hardware ray queries required for the reflection comparison");
  const steps: (() => void)[] = [];
  const shot = (name: string) => __native.sys.shot(__THREERT_SHOT_DIR__ + "/" + name + ".png");
  // Each pass owns an independent color history. Prime both at the first
  // pose, then advance the same object once per pose on all three paths.
  for (const method of extra) steps.push(() => method.render(scene,camera));
  for (const [label, y] of __THREERT_POSES__) {
    steps.push(() => {
      warm.position.y = y;
      warm.visible = y > 0;
      renderer.render(scene, camera);
      shot(label + "-base");
    }, () => {
      pipeline.render();
      shot(label + "-ssr");
    }, () => {
      traced.render(scene, camera);
      if (!traced.stats.bounce || !traced.stats.active) throw new Error("Missing ray reflections");
      shot(label + "-rt");
    });
    for (const method of extra) steps.push(() => {
      method.render(scene,camera);
      if (!method.stats.reflectionHistory) throw new Error("Lost reflection history at " + label);
      shot(label + "-" + method.stats.reflectionMode);
    });
  }
  steps.push(() => {
    warm.position.y = 3.38;
    warm.visible = true;
    camera.fov = 73;
    camera.updateProjectionMatrix();
    traced.render(scene, camera);
    shot("overview");
  });
  const step = () => {
    try {
      steps.shift()!();
      if (steps.length) requestAnimationFrame(step);
      else __native.sys.exit(0);
    } catch (error) { console.error(String(error)); __native.sys.exit(1); }
  };
  requestAnimationFrame(step);
}

main().catch(error => { console.error(String(error)); __native.sys.exit(1); });
