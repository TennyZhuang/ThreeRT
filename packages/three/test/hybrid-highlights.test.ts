import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { checkHybridOptions } from "../src/hybrid-options.ts";
import { context } from "three/tsl";
import { directLights, type DirectHighlights } from "../src/hybrid-highlights.ts";
import { SpecularAA } from "../src/hybrid-specular-aa.ts";
import type { Builder } from "../src/three-compat.ts";
import { LightWriter, sourceRadius } from "../src/hybrid-lights.ts";

test("only standard point and spot sources change the standard light list", () => {
  assert.throws(() => checkHybridOptions({ finiteLightSpecular: 1 as unknown as boolean }), /finiteLightSpecular/);
  const renderer = {} as T.WebGPURenderer;
  const scene = new T.Scene(), camera = new T.PerspectiveCamera();
  const material = new T.MeshStandardNodeMaterial();
  const object = new T.Mesh(new T.PlaneGeometry(), material);
  const light = new T.PointLight();
  const lightsNode = new T.LightsNode().setLights([light]);
  const base = { renderer, scene, camera, material, object, context: {}, lightsNode };
  function setup(overrides: Partial<typeof base> = {}, visible = true, radius: number | undefined = 0) {
    const builder = { ...base, ...overrides };
    return directLights(builder, builder.lightsNode, { radius, visible });
  }
  assert.notEqual(setup(), lightsNode);
  const sun = new T.DirectionalLight();
  sun.userData.radius = 1;
  const distant = new T.LightsNode().setLights([sun]);
  assert.equal(setup({ lightsNode: distant }), distant);

  light.userData.radius = 0;
  const local = setup();
  assert.notEqual(local, lightsNode);
  assert.deepEqual(local.getLights(), [light]);
  const hidden = setup({ lightsNode: distant }, false);
  assert.notEqual(hidden, distant);
  assert.deepEqual(hidden.getLights(), [sun]);
  assert.equal(lightsNode.setupDirectLight, T.LightsNode.prototype.setupDirectLight);
  const custom = new T.MeshStandardNodeMaterial();
  custom.lightsNode = new T.LightsNode().setLights([new T.SpotLight()]);
  assert.equal(setup({ material: custom }), lightsNode);
  custom.lightsNode = null;
  custom.setupLightingModel = () => new T.PhysicalLightingModel();
  assert.equal(setup({ material: custom }), lightsNode);
  class CustomLights extends T.LightsNode {}
  const special = new CustomLights().setLights([light]);
  assert.equal(setup({ lightsNode: special }), special);
});

test("explicit radius agrees with shadow sampling while the implicit shadow default stays separate", () => {
  const light = new T.SpotLight();
  const writer = new LightWriter();
  const radius = () => writer.write(light, new Float32Array(16), 0, 4, 8, 12);
  for (const value of [0, 0.25, 2, 2000]) {
    light.userData.radius = value;
    assert.equal(sourceRadius(light, 0), Math.min(1000, value));
    assert.equal(radius(), sourceRadius(light, 0));
  }
  for (const value of [undefined, NaN, -1, Infinity, "1"]) {
    light.userData.radius = value;
    assert.equal(sourceRadius(light, 0), 0);
    assert.equal(radius(), writer.defaultRadius);
  }
});

// Build the camera shader on the CPU, as the hybrid pass installs its hooks.
function fragment(direct: DirectHighlights, light: T.Light = new T.PointLight()) {
  const material = new T.MeshPhysicalNodeMaterial({ clearcoat: 1, normalMap: new T.DataTexture(new Uint8Array(4), 1, 1) });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  const target = new T.RenderTarget(1, 1);
  const renderer = new T.WebGPURenderer({ canvas: { width: 1, height: 1, style: {} } as HTMLCanvasElement });
  Object.assign(renderer, {
    getRenderTarget: () => target, getMRT: () => null,
    hasFeature: () => false, hasCompatibility: () => false,
    _bindings: { getSharedBindGroup: (group: unknown) => group },
  });
  const builder = new T.WGSLNodeBuilder(mesh, renderer) as T.WGSLNodeBuilder & {
    build(): void; scene: T.Scene; fragmentShader: string; lightsNode: T.LightsNode; context: object;
  };
  const lights = new T.LightsNode().setLights([light]);
  const node = context({ overrideNodes: new Map([[lights, (b: Builder) => directLights(b, lights, direct)]]) });
  try {
    builder.camera = new T.PerspectiveCamera();
    builder.scene = new T.Scene();
    builder.lightsNode = lights;
    Object.assign(builder.context, (node as unknown as { value: object }).value);
    builder.build();
    return builder.fragmentShader;
  } finally {
    mesh.geometry.dispose();
    material.normalMap?.dispose();
    material.dispose();
    target.dispose();
    renderer.dispose();
  }
}

test("the camera shader widens local highlights in both lobes and leaves distant lights alone", () => {
  const calls = (code: string) => code.split("fn main(")[1]!.match(/diskSpecularWeight\(/g)?.length ?? 0;
  assert.equal(calls(fragment({ radius: 0, visible: true })), 2);
  assert.equal(calls(fragment({ radius: 0, visible: true }, new T.DirectionalLight())), 0);
  assert.equal(calls(fragment({ visible: true })), 0);
});

test("lobe widths are filtered before the lighting model derives its energy terms", () => {
  const plain = fragment({ visible: true });
  const filtered = fragment({ visible: true, filter: new SpecularAA() });
  const widths = (code: string) => code.slice(0, code.indexOf("textureSampleLevel(")).match(/\bRoughness = /g)?.length;
  assert.equal(widths(filtered)! - widths(plain)!, 1);
});
