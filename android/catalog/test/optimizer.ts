// Use a separately bundled copy of Three, just like a publisher's page.
// Chromium only sees routes served by this test. No device or catalog needed.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { buildOptimizer } from '../../tools/build-optimizer.ts';

export async function portablePixels(browser: Browser) {
  const page = await browser.newPage();
  const temp = mkdtempSync(join(tmpdir(), 'threert-optimizer-'));
  try {
    const module = join(temp, 'optimizer.mjs');
    await buildOptimizer(module);
    const guest = await build({
      stdin: {
        resolveDir: import.meta.dirname,
        contents: `
      import * as T from 'three/webgpu';
      import * as N from 'three/tsl';
      import {WebGLRenderer} from 'three';
      Object.assign(globalThis,{T,N,WebGLRenderer});
    `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
    });
    await page.route('**/*', (route) =>
      route.request().url() === 'https://portable.test/optimizer.mjs'
        ? route.fulfill({ path: module, contentType: 'text/javascript' })
        : route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
    );
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text().slice(0, 300));
    });
    await page.goto('https://portable.test/');
    await page.addScriptTag({ content: guest.outputFiles[0].text });
    const result = await page.evaluate(async (url) => {
      const { T, N, WebGLRenderer } = globalThis as any;
      const { optimize } = await import(url);
      const camera = new T.PerspectiveCamera(55, 1, 0.1, 8);
      camera.position.z = 3;
      const scene = new T.Scene();
      const geometry = new T.SphereGeometry(1, 60, 36);
      const material = new T.MeshStandardMaterial({ color: 0xd03220 });
      const mesh = new T.Mesh(geometry, material);
      scene.add(mesh, new T.AmbientLight(0xffffff, 2));
      const index = geometry.index;
      const gl = new WebGLRenderer({ preserveDrawingBuffer: true });
      gl.setSize(128, 128);
      const adapted = optimize(gl);
      await adapted.ready;
      gl.render(scene, camera);
      const context = gl.getContext(),
        pixel = new Uint8Array(4);
      context.readPixels(64, 64, 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel);
      const triangles = gl.info.render.triangles;
      const retained = mesh.material === material && mesh.geometry === geometry && index === geometry.index;
      const full = index.count / 3;
      material.dispose();
      geometry.dispose();
      gl.dispose();
      const r = new T.WebGPURenderer({ antialias: true });
      const gpu = optimize(r);
      r.setSize(128, 128);
      await r.init();
      if (!r.backend.isWebGPUBackend) throw Error('WebGPU adapter required');
      const device = r.backend.device;
      device.pushErrorScope('validation');
      const samples = [];
      for (const displaced of [false, true]) {
        const layer = new T.Scene(),
          m = new T.MeshLambertNodeMaterial();
        m.name = displaced ? 'arbitrary' : '';
        if (displaced) m.positionNode = N.positionLocal.add(N.vec3(0, 0, 0.02));
        let graph = N.color(0x245fe1);
        for (let i = 1; i <= 24; i++) graph = graph.add(N.mx_noise_float(N.positionLocal.mul(i)).mul(0.005));
        const mask = N.smoothstep(0.01, 0.08, N.positionLocal.x.mul(48).fract());
        const paint = (m.colorNode = N.mix(graph, N.color(0x21a0ff), mask).mul(0.87).add(0.06));
        const plane = new T.PlaneGeometry(3, 3, 100, 96);
        layer.add(new T.Mesh(plane, m), new T.AmbientLight(0xffffff, 2));
        const pass = N.pass(layer, camera),
          pipeline = new T.RenderPipeline(r, pass.getTextureNode());
        gpu.pipeline(pipeline);
        pipeline.render();
        const canvas = document.createElement('canvas');
        const copy = canvas.getContext('2d')!;
        copy.drawImage(r.domElement, 0, 0);
        const [red, , blue] = copy.getImageData(64, 64, 1, 1).data;
        await device.queue.onSubmittedWorkDone();
        const { plan, paint: count, detail } = gpu.stats();
        samples.push({ red, blue, plan, count, detail, same: m.colorNode === paint });
        pipeline.dispose();
        plane.dispose();
        m.dispose();
      }
      const fault = (await device.popErrorScope())?.message;
      r.dispose();
      return { retained, triangles, full, pixel: [...pixel], samples, fault };
    }, 'https://portable.test/optimizer.mjs');
    assert.deepEqual(errors, []);
    assert.equal(result.fault, undefined);
    assert.ok(result.retained && result.pixel[0] > result.pixel[2]);
    assert.ok(result.triangles > 0 && result.triangles < result.full);
    for (const [i, sample] of result.samples.entries()) {
      assert.ok(sample.same && sample.blue > sample.red, JSON.stringify(sample));
      assert.equal(sample.plan, 'inline');
      assert.equal(sample.count, i + 1);
      assert.equal(sample.detail, i + 1);
    }
    console.log('Standalone WebGL and WebGPU optimizer pixels, geometry and material paths passed');
  } finally {
    await page.close();
    rmSync(temp, { recursive: true, force: true });
  }
}
