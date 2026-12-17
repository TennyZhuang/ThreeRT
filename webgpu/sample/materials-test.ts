// Compare grouped, clipped surfaces against explicit split geometry. The
// references have real holes and no candidate queries or material indirection.
import * as THREE from "three/webgpu";
import { cubeTexture, float, screenUV, uniform, vec3 } from "three/tsl";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createHybridPass, type HybridOptions } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { exit(code: number): void; shot(path: string): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }

async function main() {
  const renderer = new THREE.WebGPURenderer({ canvas: __threertGpuCanvas, antialias: false });
  renderer.setSize(innerWidth, innerHeight, false);
  await renderer.init();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x141221);
  const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 40);
  camera.position.set(0, 2.35, 6);
  camera.lookAt(0, 0.36, 0);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30),
    new THREE.MeshStandardMaterial({ metalness: 1, color: 0xe8e5ff, roughness: 0.055 }));
  floor.rotation.x = -Math.PI / 2;
  floor.castShadow = floor.receiveShadow = true;
  const sun = new THREE.DirectionalLight(0xffffec, 2.6);
  sun.position.set(3, 4, -5);
  sun.castShadow = true;
  scene.add(floor, sun, new THREE.HemisphereLight(0xaac8ff, 0x956784, 1.1));
  const mask = new THREE.DataTexture(new Uint8Array([0,255,0,255, 255,0,0,255]), 2, 1);
  mask.magFilter = mask.minFilter = THREE.LinearFilter;
  mask.needsUpdate = true;
  const red = new THREE.MeshBasicMaterial({ color: 0xfc3041 });
  const cyan = new THREE.MeshBasicMaterial({ color: 0x11ffff });
  const cutout = new THREE.MeshBasicMaterial({ color: cyan.color, alphaTest: 0.5, alphaMap: mask });
  const plane = (x: number, w = 1.8) => new THREE.PlaneGeometry(w, 1.8).translate(x,1.14,-0.35);
  const panels = mergeGeometries([plane(-3), plane(-1), plane(1), plane(3)], true);
  panels.setDrawRange(6, 12);
  const grouped = new THREE.Mesh(panels, [cyan, red, cutout, red]);
  const separate = new THREE.Group();
  const left = new THREE.Mesh(plane(-1), red);
  const right = new THREE.Mesh(plane(1.45,0.9), cyan);
  separate.add(left,right);
  left.castShadow = right.castShadow = grouped.castShadow = true;
  scene.add(grouped, separate);

  const render = async (pass: ReturnType<typeof createHybridPass>, name: string) => {
    await next();
    pass.render(scene, camera);
    const s = pass.stats;
    check(s.active && !s.skippedMeshes && !s.skippedTextures, name + " failed " + JSON.stringify(s));
    console.log("materials", name, s.triangles, s.instances, s.materialGroups, s.maskedGroups,
      s.blasBuilds, s.materialUploadBytes);
    __native.sys.shot(__THREERT_SHOT_DIR__ + "/material-" + name + ".png");
  };
  async function compare(name: string, options: HybridOptions) {
    const pass = createHybridPass(renderer, { denoiser: "off", lightRadius: 0, ...options });
    separate.visible = false;
    grouped.visible = true;
    await render(pass, name);
    const s = pass.stats;
    check(s.triangles === 6 && s.instances === 2 && s.materialGroups === 2 && s.maskedGroups === 1, name + " groups");
    await next();
    pass.render(scene, camera);
    check(!s.blasBuilds && !s.tlasBuilt && s.materialUploadBytes === 0, name + " steady");
    grouped.visible = false;
    separate.visible = true;
    pass.resetHistory();
    await render(pass, name + "-split");
    pass.dispose();
  }
  await compare("mirror", { reflectionSamples: 4, aoSamples: 0 });
  floor.material.metalness = 0;
  floor.material.roughness = 0.65;
  await compare("shadow", { aoSamples: 0 });
  await compare("ambient", { shadows: false, aoSamples: 24, aoRadius: 2 });
  await compare("diffuse", { diffuseSamples: 12, aoSamples: 0 });
  floor.material.metalness = 1;
  floor.material.roughness = 0.055;
  const plain = panels.toNonIndexed();
  plain.setDrawRange(6,12);
  grouped.geometry = plain;
  await compare("nonindexed", { reflectionSamples: 4, aoSamples: 0, denoiser: "temporal" });
  const pass = createHybridPass(renderer, { reflectionSamples: 4, aoSamples: 0, denoiser: "off" });
  separate.visible = false;
  grouped.visible = true;
  await render(pass, "before");
  cutout.opacity = 0.2;
  await render(pass, "faded");
  check(!pass.stats.tlasBuilt, "opacity rebuilt geometry");
  cutout.opacity = 1;
  plain.setDrawRange(12, 6);
  await render(pass, "clipped");
  check(pass.stats.tlasBuilt && pass.stats.triangles === 4, "stale drawRange");
  plain.setDrawRange(6,12);
  await render(pass, "restored");
  pass.dispose();

  // Six differently colored faces exercise the WebGPU X-axis convention.
  // Write a separate mip and repaint one face without replacing the texture.
  grouped.visible = false;
  const emitter = new THREE.MeshBasicNodeMaterial();
  const panel = new THREE.Mesh(plane(0, 2.7), emitter);
  scene.add(panel);
  const probe = new THREE.CubeRenderTarget(32, { type: THREE.HalfFloatType,
    generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  probe.texture.mipmapsAutoUpdate = false;
  const faceColors = [0xff0000,0x00ffff,0x00ff00,0xff00ff,0x0000ff,0xffff00];
  const paint = (face: number, color: number) => {
    renderer.setRenderTarget(probe, face);
    renderer.setClearColor(color, 1);
    renderer.clear();
    renderer.setRenderTarget(null);
  };
  for (let face = 0; face < 6; face++) paint(face, faceColors[face]);
  // Fill exactly mip 1 without triggering automatic mip generation.
  const backend = renderer.backend as unknown as { device: GPUDevice; get(t: THREE.Texture): { texture: GPUTexture } };
  const encoder = backend.device.createCommandEncoder();
  for (let face = 0; face < 6; face++) {
    const view = backend.get(probe.texture).texture.createView({ dimension: "2d", baseArrayLayer: face,
      arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 });
    encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store",
      clearValue: { r: 1, g: 0, b: 1, a: 1 } }] }).end();
  }
  backend.device.queue.submit([encoder.finish()]);
  const direction = uniform(new THREE.Vector3(0, 1, 0));
  const level = uniform(0);
  emitter.colorNode = cubeTexture(probe.texture, direction).level(level).rgb;
  const mirrors = createHybridPass(renderer, { reflectionSamples: 4, aoSamples: 0, shadows: false,
    denoiser: "off", diagnostics: true });
  for (let i = 0; i < 6; i++) {
    direction.value.set(0,0,0).setComponent(i >> 1, (i % 2 ? -1 : 1) * (i < 2 ? -1 : 1));
    await render(mirrors, "cube" + i);
    const stats = mirrors.stats;
    check(!stats.partialMaterials && !stats.fallbackMaterials && stats.cubeTextures === 1 &&
      !stats.textureCopies && (i === 0 || !stats.tlasBuilt), "cube binding " + JSON.stringify(mirrors.diagnostics));
  }
  level.value = 1;
  await render(mirrors, "mip");
  level.value = 0;
  paint(5,0x00ff00);
  await render(mirrors, "probe-update");
  check(!mirrors.stats.tlasBuilt && !mirrors.stats.textureCopies, "probe update");
  const lacquer = new THREE.MeshPhysicalNodeMaterial({ color: 0x000000, roughness: 0.96, metalness: 0.8 });
  const coat = uniform(0);
  lacquer.clearcoatNode = coat;
  lacquer.clearcoatRoughnessNode = float(0.05);
  lacquer.envNode = cubeTexture(probe.texture, direction).level(float(0)).rgb.mul(10);
  const body = new THREE.Mesh(panel.geometry, lacquer);
  panel.visible = false;
  scene.add(body);
  await render(mirrors, "bare");
  coat.value = 1;
  await render(mirrors, "coated");
  check(!mirrors.stats.tlasBuilt && !mirrors.stats.partialMaterials && !mirrors.stats.fallbackMaterials,
    "coat update " + JSON.stringify(mirrors.diagnostics));
  lacquer.emissiveNode = vec3(screenUV, 0);
  lacquer.needsUpdate = true;
  await render(mirrors, "screen");
  const details = mirrors.diagnostics?.draws.find(d => d.objectId === body.id);
  check(details?.coverage === "partial" && details.compiled.includes("clearcoatNode") &&
    details.issues.some(n => n.slot === "emissiveNode" && n.needs?.some(v => v.includes("screen space"))),
    "missing per-slot diagnostics " + JSON.stringify(details));
  mirrors.dispose();
  probe.dispose();

  body.visible = false;
  const wall = new THREE.Mesh(plane(0, 2.7), red);
  const ink = new THREE.MeshBasicMaterial({ color: 0x00ffff, transparent: true, depthWrite: false,
    alphaMap: mask, side: THREE.DoubleSide });
  ink.userData.threeRTDecal = { depth: 0.025 };
  const label = new THREE.Mesh(wall.geometry, ink);
  label.position.z = 0.005;
  label.castShadow = true;
  scene.add(wall, label);
  const prints = createHybridPass(renderer, { diagnostics: true, reflectionSamples: 4, aoSamples: 0,
    shadows: false, denoiser: "off" });
  await render(prints, "label");
  check(prints.stats.decalGroups === 1 && prints.diagnostics?.draws.some(d => d.role === "decal"),
    "decal not classified");
  ink.opacity = 0.5;
  await render(prints, "blend");
  check(!prints.stats.tlasBuilt, "opacity updated decal geometry");
  ink.opacity = 1;
  label.position.z = 0.1;
  await render(prints, "separated");
  check(prints.stats.blasBuilds === 0 && prints.stats.instanceUpdates === 1, "decal movement");
  label.position.z = 0.005;
  label.position.x = -1.35;
  await render(prints, "moved");
  const top = new THREE.Mesh(wall.geometry, new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, color: 0x33ff00, side: THREE.DoubleSide }));
  top.position.z = 0.008;
  top.userData.threeRTDecal = true;
  top.renderOrder = 2;
  scene.add(top);
  await render(prints, "over");
  top.renderOrder = -1;
  await render(prints, "under");
  check(!prints.stats.tlasBuilt, "layer order should be a shading change");
  prints.dispose();
  await next();
  console.log("material checks passed");
  __native.sys.exit(0);
}
main().catch(error => { console.error(String(error), error.stack); __native.sys.exit(1); });
