import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { prepareMaterials, materialStats } from "../../runtime/materials.ts";
import { installRenderer, readTargetPixels } from "../../runtime/renderer.ts";

Object.assign(globalThis, { THREE, TSL });

const vertexShader = "varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }";
function setup() {
  // No GPU device or WebGL context is obtained by constructing an uninitialized renderer.
  const renderer: any = new THREE.WebGPURenderer({
    canvas: { width: 64, height: 64, style: {}, addEventListener() {}, removeEventListener() {} } as any,
  });
  prepareMaterials(renderer, null);
  return renderer;
}

test("renderer configuration is idempotent and reports actual backing dimensions", () => {
  const messages: unknown[] = [];
  installRenderer(m => messages.push(m));
  const renderer = {
    backend: { isWebGPUBackend: true }, _getFallback: () => {}, coordinateSystem: 2001,
    domElement: { width: 1280, height: 720 }, render() {}, _updateCamera() {},
  };
  const configure = (globalThis as any).__threeRTConfigure;
  configure(renderer);
  configure(renderer);
  renderer.render();
  renderer.render();
  renderer.domElement.height = 540;
  renderer.render();
  assert.equal(renderer._getFallback, null);
  assert.deepEqual(messages, [
    { type: "backing", width: 1280, height: 720 }, { type: "backing", width: 1280, height: 540 },
  ]);
  assert.throws(() => configure({ backend: {} }), /requires a WebGPU backend/);
});

test("ordinary materials retain the native path and a second install costs no traversal", () => {
  const r = setup();
  const hook = r.library.fromMaterial;
  prepareMaterials(r, { traverse() { throw Error("unexpected walk"); } });
  assert.equal(r.library.fromMaterial, hook);
  const ordinary = new THREE.MeshStandardMaterial();
  assert.equal(r.library.fromMaterial(ordinary).isMeshStandardNodeMaterial, true);
  const node = new THREE.MeshBasicNodeMaterial();
  assert.equal(r.library.fromMaterial(node), node);
  assert.equal(materialStats(r)?.shaders, 0);
});

test("GLSL maps to a node graph, including texture fetches, conditional returns and discard", () => {
  const r = setup();
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: [
      "varying vec2 v; uniform sampler2D source; uniform float strength; uniform vec3 tint;",
      "void main(){ vec4 prior=texelFetch(source,ivec2(gl_FragCoord.xy),0);",
      "if(strength<.1){gl_FragColor=prior;return;}",
      "if(v.x<.1)discard;gl_FragColor=vec4(mix(prior.rgb,tint,strength),prior.a);}",
    ].join("\n"),
    uniforms: { source: { value: new THREE.RenderTarget(8, 8).texture }, strength: { value: .5 }, tint: { value: new THREE.Color() } },
  });
  const node = r.library.fromMaterial(material);
  assert.ok(node.vertexNode.isNode && node.fragmentNode.isNode);
  assert.deepEqual(materialStats(r), { shaders: 1, patches: 0, sprites: 0, fallbacks: 0, reasons: [] });
});

test("stock onBeforeCompile remains lit and can patch geometry and color with a bounded loop", () => {
  const r = setup();
  const material = new THREE.MeshPhysicalMaterial();
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>", "transformed.y += .15;");
    shader.uniforms.mixWeights = { value: [.2, .3, .5] };
    shader.fragmentShader = "uniform float mixWeights[3];\n" + shader.fragmentShader.replace(
      "#include <color_fragment>",
      "{ float weights[3]=float[3](.5,.3,.2); float w=0.; for(int j=0;j<3;j++) w+=mixWeights[j]*weights[j]; diffuseColor.rgb*=w; }"
    );
  };
  const node = r.library.fromMaterial(material);
  assert.ok(node.isMeshPhysicalNodeMaterial && node.positionNode && node.colorNode);
  assert.equal(materialStats(r)?.patches, 1);
  assert.equal(materialStats(r)?.fallbacks, 0);
});

test("unsupported statements produce bounded diagnostics without evaluating guest text", () => {
  const r = setup();
  for (let i = 0; i < 10; i++) r.library.fromMaterial(new THREE.ShaderMaterial({
    vertexShader, fragmentShader: "void main(){gl_FragColor=unsupported" + i + "(1.);}",
  }));
  const stats = materialStats(r)!;
  assert.equal(stats.fallbacks, 10);
  assert.equal(stats.reasons.length, 8);
  stats.reasons.length = 0;
  assert.equal(materialStats(r)?.reasons.length, 8);
});

test("readback converts GL origin, reverses rows, and releases the target while mapping", async () => {
  const target = { width: 5, height: 6 };
  let current: object | null = target;
  const renderer = {
    getRenderTarget: () => current,
    setRenderTarget: (value: object | null) => { current = value; },
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, hasInitialized: () => true,
    async readRenderTargetPixelsAsync(...args: any[]) {
      assert.equal(current, null);
      assert.deepEqual(args, [target, 1, 3, 1, 2, 0, 0]);
      return new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    },
  };
  const buffer = new Uint8Array(8);
  await readTargetPixels.call(renderer, target, 1, 1, 1, 2, buffer);
  assert.equal(current, target);
  assert.deepEqual([...buffer], [5, 6, 7, 8, 1, 2, 3, 4]);
  await assert.rejects(readTargetPixels.call(renderer, target, 0, 5, 1, 2, buffer), /outside/);
});
