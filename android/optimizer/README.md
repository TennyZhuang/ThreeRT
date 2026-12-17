# Portable Three.js optimizer

This opt-in JavaScript module runs alongside a Three.js r187 renderer. It can run in a browser, in WebView, or in ThreeRT's JavaScriptCore host. The host still owns the graphics device, page lifecycle, scheduling, input, and asset loading. The optimizer receives a renderer and optionally its render pipeline. It has no game manifest, device model or game-specific settings.

## Try it on a page

Run from the repository root with Node 24.

```sh
npm ci
npm --prefix android ci
npm --prefix android run build:optimizer
```

Serve `out/android/optimizer.mjs` with your page. No npm package installation is required on the client. Call `optimize` before the first `init` or draw. Repeated calls return the same handle. An unsupported renderer returns `undefined`. Choose the policy once per renderer and create a fresh renderer and scene for an unmodified comparison.

```js
import { WebGPURenderer, RenderPipeline } from 'three/webgpu';
import { pass } from 'three/tsl';
import { optimize } from './optimizer.mjs';

const renderer = new WebGPURenderer({ canvas, antialias: true });
const policy = optimize(renderer);
await renderer.init();

const color = pass(scene, camera);
const pipeline = new RenderPipeline(renderer, color.getTextureNode());
policy?.pipeline(pipeline);
pipeline.render();
console.log(policy?.stats());
```

With `WebGLRenderer` the display hook runs at draw submission. The WASM simplifier loads asynchronously. The original geometry can be drawn while it loads.

```js
import { WebGLRenderer } from 'three';
import { optimize } from './optimizer.mjs';

const renderer = new WebGLRenderer({ canvas });
const policy = optimize(renderer);
await policy?.ready;
renderer.render(scene, camera);
```

## What can change

- Screen rendering can use fewer samples, smaller shadow maps, simpler lighting and reduced draw indices. WebGPU can also interpolate eligible surface arithmetic, cull plain opaque instances, and render a recognized single camera pass directly. Effects such as bloom, highlights and fine details can visibly change. Inspect a moving scene and interactive elements before enabling it.
- The simplifier uses the host's native mesh operation when available, otherwise WASM. It keeps source indices for queries. Unsupported attributes, partial draws and edited streams keep their source geometry. As with Three.js itself, mark edited buffers with `needsUpdate`.
- Explicit pipeline registration allows the optimizer to inspect node edges. Unknown outputs, history, multiple views, arbitrary offscreen targets and XR retain their pipeline. A supported emissive attachment is removed only on the temporary display material view. The original material and exposure survive the draw.
- Inspect `stats().geometry` for availability and reduction counts. A successful attachment can still leave all draws unchanged. The optimizer never changes simulation time or canvas dimensions.

## Compare hosts

In the Android development build, [the benchmark runner](../bench/USAGE.md) pairs `web` with `web-opt` and `original` with `original-opt`. Both opt-ins evaluate the same `portable.js`. Only fixed-size direct benchmarks with the original preset accept the flag. The release APK and standalone game packages omit this comparison module. Keep authored quality in [the existing manifest](../HANDHELD.md#one-quality-contract).

Run the offline unit and browser checks from the repository root. Use a Chromium executable with WebGPU support for the second command.

```sh
node --test tools/three/test/optimizer.test.ts
TRT_CHROMIUM=/path/to/chromium node android/catalog/test/browser.ts
```

On a Mac with a GPU, the first native check below runs the actual JavaScriptCore bundle and reads back a frame. The second fetches a pinned solo project and waits for active play. Replace `ALIAS` with a catalog alias. These checks exercise Metal. Android performance requires separate device measurements.

```sh
node android/build.ts --js-only
cargo test --locked --release --manifest-path android/native/Cargo.toml portable_policy -- --ignored
THREERT_TRIAL=ALIAS THREERT_TRIAL_OPTIMIZE=1 cargo test --locked --release --manifest-path android/native/Cargo.toml native_catalog_trial -- --ignored --nocapture
```
