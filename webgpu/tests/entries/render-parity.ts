// The same Three entry is bundled unmodified for chromium and the native
// application. The harness supplies only a frame recorder and a completion
// callback. No native rendering extensions are visible to the scene.
import * as T from "three/webgpu";
import {
  Fn,
  packNormalToRGB,
  float,
  mix,
  mrt,
  normalView,
  output,
  pass,
  positionLocal,
  screenUV,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  velocity,
} from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";

declare const captureFrame: (name: string) => Promise<void>;
declare const finishFrames: (report: unknown) => void;
const next = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
function check(condition: unknown, message: string) {
  if (!condition) throw Error(message);
}
const renderer = new T.WebGPURenderer({ antialias: false, alpha: false });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight, false);
await renderer.init();
check((renderer.backend as T.WebGPUBackend).isWebGPUBackend, "WebGPU backend required");
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const camera = new T.OrthographicCamera(-3, 3, 2, -2, 0.1, 20);
camera.position.z = 6;
scene.background = new T.Color(0x101928);
const shift = uniform(0.12),
  tint = uniform(new T.Color(0xff6e31));
const paint = Fn(() => {
  const p = uv().sub(0.5);
  const grid = p.x.mul(8).add(p.y.mul(6)).add(shift).fract();
  const w = grid.fwidth().min(0.15);
  const stripe = smoothstep(float(0.35).sub(w), float(0.35).add(w), grid);
  return mix(vec3(0.018, 0.085, 0.27), tint.mul(1.6), stripe);
});
const material = new T.MeshStandardNodeMaterial({ roughness: 0.38, metalness: 0.12 });
material.colorNode = paint();
material.positionNode = positionLocal.add(vec3(0, positionLocal.x.mul(5).sin().mul(shift), 0));
const plane = new T.Mesh(new T.PlaneGeometry(2.3, 2.65, 36, 12), material);
plane.position.x = -1.45;
const metal = new T.MeshStandardNodeMaterial({ roughness: 0.36 });
metal.colorNode = vec3(0.022, 0.35, 0.54);
metal.emissiveNode = smoothstep(0.65, 0.66, uv().y).mul(vec3(0.08, 1.7, 2.3));
const sphere = new T.Mesh(new T.SphereGeometry(1.19, 48, 32), metal);
sphere.position.x = 1.35;
const key = new T.DirectionalLight(0xffecd4, 2.1);
key.position.set(-2, 2, 4);
scene.add(plane, sphere, key, new T.HemisphereLight(0xe3faff, 0x6671aa, 1.1));
const stamps: number[][] = [];
let before = 0,
  after = 0,
  objectBefore = 0,
  objectAfter = 0;
scene.onBeforeRender = () => before++;
scene.onAfterRender = () => after++;
plane.onBeforeRender = () => objectBefore++;
plane.onAfterRender = () => objectAfter++;
const draw = async (name: string, render: () => void) => {
  await next();
  before = after = objectBefore = objectAfter = 0;
  render();
  stamps.push([before, after, objectBefore, objectAfter]);
  check(
    !renderer.getMRT() && !renderer.getRenderTarget() && !renderer.getRenderObjectFunction(),
    name + " leaked state"
  );
  await captureFrame(name);
};
await renderer.compileAsync(scene, camera);
await draw("direct", () => renderer.render(scene, camera));
shift.value = 0.23;
tint.value.set(0xb128ff);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.82;
const beauty = pass(scene, camera);
beauty.setMRT(mrt({ output, normal: packNormalToRGB(normalView), velocity }));
const rgb = beauty.getTextureNode("output");
const normals = beauty.getTextureNode("normal");
const motion = beauty.getTextureNode("velocity");
const debug = screenUV.x.lessThan(0.5).select(rgb, vec4(normals.xyz, 1));
const pipeline = new T.RenderPipeline(renderer, debug);
await beauty.compileAsync(renderer);
await draw("mrt", () => pipeline.render());
const glow = bloom(rgb, 0.6, 0.35, 0.65);
pipeline.outputNode = vec4(rgb.rgb.add(glow.rgb).add(motion.xy.length().mul(0.4)), 1);
pipeline.needsUpdate = true;
sphere.position.x = 1.65;
await draw("bloom", () => pipeline.render());
const target = new T.RenderTarget(113, 73, { type: T.UnsignedByteType });
const display = new T.NodeMaterial();
display.fragmentNode = texture(target.texture, vec2(screenUV.x.oneMinus(), screenUV.y));
const quad = new T.QuadMesh(display);
let pixels: number[] = [];
async function repaint() {
  renderer.setRenderTarget(target);
  try {
    renderer.render(scene, camera);
    // A narrow, non-aligned rectangle catches origin and row padding bugs.
    const data = await renderer.readRenderTargetPixelsAsync(
      target,
      Math.floor(target.width * 0.25),
      Math.floor(target.height * 0.45),
      5,
      3
    );
    check(
      (data as Uint8Array).some((v, i) => i % 4 !== 3 && v > 16),
      "readback missed the material"
    );
    pixels.push(...Array.from(data as Uint8Array));
  } finally {
    renderer.setRenderTarget(null);
  }
}
await repaint();
await draw("blit", () => quad.render(renderer));
target.setSize(187, 99);
target.scissorTest = true;
target.scissor.set(0, 0, 134, 99);
shift.value = -0.11;
await repaint();
await draw("resize", () => quad.render(renderer));
check(pixels.length === 120 && pixels.some(v => v > 0 && v < 255), "invalid readback");

// Sample the resolved image. The camera's target and the canvas have
// different extents, so this also exercises the viewport restoration.
const msaa = new T.RenderTarget(241, 159, { samples: 4, type: T.HalfFloatType });
display.fragmentNode = texture(msaa.texture, screenUV);
display.needsUpdate = true;
await draw("msaa", () => {
  renderer.setRenderTarget(msaa);
  try {
    renderer.render(scene, camera);
  } finally {
    renderer.setRenderTarget(null);
  }
  quad.render(renderer);
});

// Keep the drawing buffer size constant while changing logical dimensions.
// Two views share the screen, each with a different material selection.
const w = innerWidth / 2,
  h = innerHeight / 2;
renderer.setPixelRatio(2);
renderer.setSize(w, h, false);
check(
  renderer.getDrawingBufferSize(new T.Vector2()).equals(new T.Vector2(innerWidth, innerHeight)),
  "drawing buffer size"
);
const replacement = new T.MeshBasicNodeMaterial({ color: 0xffbc28 });
let hooks = 0;
await draw("viewports", () => {
  renderer.setScissorTest(true);
  renderer.setRenderObjectFunction((object, s, c, g, m, group, n, clip, id) => {
    hooks++;
    renderer.renderObject(object, s, c, g, object === sphere ? replacement : m, group, n, clip, id);
  });
  try {
    for (const x of [0, w / 2]) {
      renderer.setViewport(x, 0, w / 2, h);
      renderer.setScissor(x, 0, w / 2, h);
      shift.value = x === 0 ? 0.08 : -0.24;
      renderer.render(scene, camera);
    }
  } finally {
    renderer.setRenderObjectFunction(null);
    renderer.setViewport(0, 0, w, h);
    renderer.setScissor(0, 0, w, h);
    renderer.setScissorTest(false);
  }
});
check(hooks >= 4, "custom render hook was skipped");
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight, false);

const spriteMaterial = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending });
spriteMaterial.colorNode = vec3(0.04, 0.6, 1.5);
spriteMaterial.opacityNode = smoothstep(0.12, 0.5, uv().sub(0.5).length()).oneMinus().mul(0.75);
const sprite = new T.Sprite(spriteMaterial);
sprite.scale.set(3.5, 3.5, 1);
sprite.position.set(0.25, 0.25, 2);
scene.add(sprite);
await draw("sprite", () => renderer.render(scene, camera));
finishFrames({ stamps, pixels });
