// Homogeneous media have an analytic reference. Test transmission through
// an entire slab, a clipped segment, and a split ray crossing an alpha sheet.
import * as T from "three/webgpu";
import { createHybridPass, type HybridVolume } from "@threert/three/hybrid";

declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: { exit(code: number): void; shot(path: string): void } };
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
async function main() {
  const renderer = new T.WebGPURenderer({ canvas:__threertGpuCanvas, antialias:false });
  renderer.setSize(innerWidth,innerHeight,false);
  await renderer.init();
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-3.2,3.2,2,-2,0.1,40);
  camera.position.z = 2;
  const mirror = new T.Mesh(new T.PlaneGeometry(10,6),
    new T.MeshStandardMaterial({metalness:1,roughness:0.035,color:0xffffff,fog:false}));
  const blue = new T.Color().setRGB(0.08,0.28,0.9);
  // Half transmission gives 0.49 red. At 0.50 the tiny change of fog
  // distance from normalBias crosses an 8-bit sRGB rounding boundary.
  const smoke = new T.Color().setRGB(0.90,0.09,0.06);
  const back = new T.Mesh(new T.PlaneGeometry(16,10),new T.MeshBasicMaterial({ color:blue, side:T.DoubleSide }));
  back.position.z = 6;
  const medium = new T.Object3D();
  medium.position.z = 4;
  medium.scale.set(8,8,0.5);
  const settings: HybridVolume = { shape:"box",color:smoke,density:Math.LN2 };
  medium.userData.threeRTVolume = settings;
  scene.add(mirror,back,medium);
  const pass = createHybridPass(renderer,{ shadows:false, aoSamples:0, denoiser:"off",
    reflectionSamples:1,diagnostics:true,normalBias:0.0001 });
  const render = async (name: string, volumes = 0) => {
    await next();
    pass.resetHistory();
    pass.render(scene,camera);
    const s = pass.stats;
    check(s.active && !s.skippedMeshes && s.volumes === volumes && !s.skippedVolumes, name+" "+JSON.stringify(s));
    console.log("medium",name,s.instances,s.volumes);
    __native.sys.shot(__THREERT_SHOT_DIR__+"/volume-"+name+".png");
  };
  await render("box",1);
  // Both slabs transmit one half. Mixing unsorted optical integrals
  // yields 3/8 of each color even for disjoint slabs. The correct near
  // and far weights are 1/2 and 1/4 and swap with their positions.
  const mint = new T.Color(.03,.86,.16);
  const other = new T.Object3D();
  other.userData.threeRTVolume = {shape:"box",color:mint,density:Math.LN2};
  other.scale.copy(medium.scale);
  other.position.z=5;
  const mixture=smoke.clone().lerp(mint,.5);
  const slabs=async(name:string,baked:T.Color)=>{
    scene.add(medium,other);
    await render(name,2);
    scene.add(medium); // reorder the scene without moving the slabs
    await render(name+"-reorder",2);
    camera.lookAt(0,0,6);
    await render(name+"-camera",2);
    scene.remove(other,medium);
    back.material.color.copy(baked);
    await render(name+"-camera-baked");
    camera.lookAt(0,0,0);
    await render(name+"-baked");
    back.material.color.copy(blue);
  };
  medium.position.z=3;
  await slabs("near",blue.clone().lerp(mint,.5).lerp(smoke,.5));
  medium.position.z=5;
  other.position.z=3;
  await slabs("far",blue.clone().lerp(smoke,.5).lerp(mint,.5));
  medium.position.z=4;
  other.position.z=4.5;
  const half=1-Math.SQRT1_2;
  await slabs("overlap",blue.clone().lerp(mint,half).lerp(mixture,.5).lerp(smoke,half));
  other.position.z=4;
  await slabs("coincident",blue.clone().lerp(mixture,.75));
  scene.add(medium);
  // In front of the mirror, a ray crosses the slab twice. Halve the
  // coefficient so its net optical depth matches the single rear crossing.
  settings.density *= 0.5;
  medium.position.z = 1;
  await render("camera",1);
  medium.scale.set(1.2,1.2,0.5);
  settings.shape = "sphere";
  await render("sphere-camera",1);
  medium.position.z = 4;
  settings.density *= 2;
  await render("sphere",1);
  settings.shape = "box";
  medium.scale.set(8,8,0.5);
  medium.position.z = 6;
  settings.density *= 2;
  await render("clipped",1);
  medium.visible = false;
  back.material.color.copy(blue).lerp(smoke,0.5);
  await render("reference");
  back.material.color.copy(blue);
  await render("empty");
  scene.fog = new T.Fog(smoke,2,10);
  await render("linear");
  scene.fog = new T.FogExp2(smoke,Math.sqrt(Math.LN2)/6);
  await render("exp");
  const sheet = new T.Mesh(new T.PlaneGeometry(14,10),new T.MeshBasicMaterial({
    color:blue,transparent:true,opacity:0.00001,side:T.DoubleSide,depthWrite:false }));
  sheet.position.z = 3;
  scene.add(sheet);
  await render("split");
  scene.fog = null;
  medium.visible = true;
  settings.density = Math.LN2;
  medium.position.z = 3;
  await render("box-split",1);
  scene.remove(sheet,medium);
  const glass = new T.Mesh(new T.BoxGeometry(12,8,1), new T.MeshPhysicalMaterial({
    transmission:1, roughness:0, ior:1.0, thickness:1, attenuationDistance:1,
    attenuationColor:new T.Color(0.25,0.5,0.75) }));
  glass.position.z = 4;
  scene.add(glass);
  await render("glass");
  back.material.color.copy(blue).multiply(glass.material.attenuationColor);
  scene.remove(glass);
  await render("glass-baked");
  scene.add(medium);
  await render("fog-baked",1);
  scene.add(glass);
  back.material.color.copy(blue);
  await render("fog-glass",1);
  medium.visible = false;
  glass.material.transparent = true;
  glass.material.depthWrite = false;
  glass.material.opacity = 0;
  await render("glass-hidden");
  glass.material.opacity = 0.5;
  await render("glass-alpha");
  scene.remove(glass);
  const prism = new T.Mesh(new T.SphereGeometry(1.65,48,32),
    new T.MeshPhysicalNodeMaterial({transmission:1,thickness:2,roughness:0,ior:1.52}));
  prism.position.z = 4;
  scene.add(prism);
  const bands = new Uint8Array(32*4);
  for (let j=0; j<32; j++) bands.fill(j%2 ? 255 : 0,4*j,4*j+3);
  for (let j=0; j<32; j++) bands[4*j+3] = 255;
  const stripes = new T.DataTexture(bands,32,1);
  stripes.needsUpdate = true;
  stripes.magFilter = stripes.minFilter = T.LinearFilter;
  back.material.map = stripes;
  back.material.color.setHex(0xffffff);
  back.position.z = 9;
  await render("mono");
  prism.material.dispersion = 3;
  await render("dispersion");
  pass.dispose();
  await next();
  console.log("volume checks passed");
  __native.sys.exit(0);
}
main().catch(error=>{console.error(String(error),error.stack);__native.sys.exit(1);});
