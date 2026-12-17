# Meshy Land catalog for ThreeRT

Meshy Land is the default source of hosted projects in the Android library: it ships with the app and needs no setup. [`sources.json`](./sources.json) declares it as the build's `default` source, next to local files. Every hosted title is a Meshy Land title, Lockdown and Brick Siege included. The packaged `catalog.json` lists the sources, and each title names its source (see [Sources](../MENU.md#sources)). All four hosted titles run in ThreeRT with the native WebGPU renderer. Each manifest's `origin.rank` orders the library: Lockdown, Neon Coast, Brick Siege, then Snowball Showdown. Each title's `cover.webp` is its Meshy Land listing card, cropped to 2:1 and compressed to a 512 × 256 WebP, the largest texture the launcher draws (see [Sources](../MENU.md#sources)). Local projects work independently of this catalog.

## Selection and controls

[`land.json`](./land.json) records a snapshot of the [public home page](https://meshy.land/) at **2026-12-13 12:21:29.564 UTC**. Discovery found 112 unique linked listings across the displayed categories. Two lacked a seven-day count. The script sorts by descending `playersLast7Days`, breaking ties by ascending slug, and inspects the leading titles until it finds seven verified Three.js projects. Paws Clash had 525 players and used Unity, so it was excluded from this ranking. The counts describe that snapshot of the home page. The app does not rerank at launch.

| Order | Published title | Version | Players | Source | First steps on the handheld |
| ---: | --- | --- | ---: | --- | --- |
| 1 | [Lockdown](https://meshy.land/games/lockdown-d55e4ntuy2hc) | v1 | — | Meshy Land | Deploy into a solo sector wave. Move with the left stick, aim with the right stick, fire with RT and reload with X. |
| 2 | [Neon Coast](https://meshy.land/games/neon-coast-z2eikiyl4tnx) | v2 | — | Meshy Land | A starts a three-lap time attack. Steer with the left stick, accelerate with RT, brake with LT, drift with X and boost with Y. |
| 3 | [Brick Siege](https://meshy.land/games/brick-siege-zozr75j4j4cb) | v1 | — | Meshy Land | Aim with the right stick or touch, launch projectiles with RT or A, orbit with the left stick and swap ammo with Y. |
| 4 | [Snowball Showdown](https://meshy.land/games/snowball-showdown-aziya2emdfxl) | v9 | 486 | Meshy Land | A starts a solo round. Move with the left stick and aim with the right. Hold RT to pack, release to throw. |

Demolition Derby Smash, ENT Neck Dissection and 8 Seconds left the library on 2026-12-18, and the offline Orbit Foundry sample with them. The sample's code stays for the native tests. Lockdown and Brick Siege still load the WebGPU builds made for ThreeRT (`origin.playUrl` on threert.dev, version v1), not the versions currently on their Meshy Land pages.

Each `threert.json` manifest declares the title's `input` capabilities, declarative `controls` / `guide`, dual-axis `quality` ladder (`gpu` × `cpu`) and `trial` specification. All four hosted solo titles play with a controller or by touch. Snowball Showdown and Lockdown need analog sticks in controller mode, so a D-pad-only device plays them by touch when a touchscreen is present. `node android/catalog/admit.ts` prints the matrix ([Input capabilities](../INPUT.md)). A manifest may set its own `splash` ([cli/README.md](../../cli/README.md#splash)); its `image` is a PNG beside the manifest, and the build packs it as `assets/splash/<slug>.png`. Without one, the title starts with the ThreeRT mark ([Starting a title](../MENU.md#starting-a-title)).

## How a hosted project starts

The APK contains the catalog, controller mappings, one verified plan per playable entry and the optional [quality ladder](../HANDHELD.md#one-quality-contract) from each manifest. The room-only listing opens the publisher lobby and needs no native plan. Publishers host the source modules and game assets. The first launch needs network access. The Android client can reuse eligible public responses in its private cache. A cached project may still need additional assets or revalidation.

1. [Plan generation](../tools/prepare.ts) reads the versioned HTML and follows JavaScript imports in memory, including literal dynamic imports. The [graph planner](../tools/graph.ts) resolves exact names and longest-prefix mappings from a same-origin import map, then pins every executable dependency. The [planner](../tools/plan.ts) parses the syntax tree and records SHA-256 digests, module dependencies, UTF-16 lengths and structural edit ranges. It rejects unfamiliar renderer graphs, escaping imports and remaining direct GL context creation. The [plan cache](../tools/plan-cache.ts) checks the origin, entry and full plan against [plans.sha256](./plans.sha256). The Android host opens only the selected game's plan.
2. The Android resource client checks executable module bytes against their digests, including lazy imports. The document can vary by region. The native player uses it for markup and evaluates only the planned modules. The Chromium harness additionally checks the HTML digest. [The loader](../runtime/modules.ts) rejects unknown imports, cyclic static imports, invalid lengths and conflicting offsets.
3. The migrated WebGL entries (such as Snowball) use Three r187's WebGPU renderer, shared render targets, WebGPU environment-map generation and registered light nodes. The [material adapter](../runtime/materials.ts) translates the reviewed GLSL operations and material injection points into Three.js Shading Language (TSL). Point sprites use instanced quads. Asynchronous target reads restore GL row order. Existing WebGPU projects retain their own Three and TSL types. The planner removes their GL backend and disables renderer fallback. **Normal play has no WebGL rendering path.**
4. Unsupported shader translation in a pinned title raises an error. A changed executable, unknown renderer or failed WebGPU setup requires investigation before play. Treat any reported fallback, lost context, GPU validation error or stalled canvas as an invalid comparison. The generic unpinned shader fixtures deliberately exercise separate fallback diagnostics.

The PocketJS library handles selection. A transparent WebView presents inert HUD markup and relays touch and layout. It does not execute the native game's render loop. Small 2D widgets update separately. A large 2D result card that calls `toBlob` gets a bounded preview once attached. Card display does not imply recording, sharing or media export support.

## Visual differences

**Auto**, **Quality** and **Performance** can all vary the backing resolution. Auto selects the initial step from the hardware tier and the manifest ladder, then adapts to measured load. Quality favors detail and Performance favors motion. All three can run without a profile. See [adaptive rendering](../HANDHELD.md) for workload detection, limits and fallback behavior. Reduced geometry, simpler shadows, fewer multisamples and display-space transparency can all change the image. Match the actual backing size and effects before treating two runs as equal quality.

- **Snowball** uses selective geometry reduction. Eligible materials use cheaper lighting.

## Reproduce the checks

Run from the repository root with Node 24, both sets of dependencies installed and a WebGPU-capable Chromium. Set `TRT_CHROMIUM` to the executable if Playwright's default browser is unavailable.

```sh
node --test android/catalog/test/*.test.ts
node_modules/.bin/tsc -p android/catalog --noEmit
node android/catalog/test/browser.ts
```

The following checks use public GETs. Each browser trial uses a fresh context, blocks WebSockets, rejects scripts outside the plan and limits requests to the published version directory.

```sh
node android/tools/prepare.ts
node android/catalog/test/browser.ts --live --both
node android/catalog/test/browser.ts --live --rapid --check-lod-pixels
```

`--check-batch-pixels` and `--check-anatomy` checked the ENT scene, which is no longer in the catalog; they stop with "No matching single-player workload".

The library's Y action tests the native renderer. The publisher baseline is a separate developer tool. A debuggable build can run the published entry in an instrumented Android WebView. Browser `--both` checks the published entry and the migrated plan in turn. Browser `--webgl-reference` hides WebGPU only in the reference context to exercise the publisher's GL path. The release build omits the reference launcher and its instrumentation.

Both hosts use [the same controller adapter](./pad.ts) and [trial sequence](./trial.ts). A trial waits for a changed dip counter, consumed boost, snowball charge and release, an advancing timeline after model preparation, a live ride after the gate opens, or a running race clock with positive speed in Neon Coast. Manual input interrupts automation. The reference records intervals between drawn frames, backend and actual canvas size. It has no native GPU timer. Exclude diagnostic probes and mismatched or changing backing sizes from fixed-size comparisons.

### Verified scope

| Environment | Checks that passed | Limits |
| --- | --- | --- |
| Mac, Node and Chromium | Catalog tests, type checking and plan verification. The original five solo entries reached active play in both browser paths. Generated shader fixtures covered orientation, alpha, uniform changes and target readback. Same-pose checks covered geometry reduction and ENT batching. | Chromium runs ES module wrappers. Browser results cannot establish handheld performance. |
| Mac, extended interaction checks | Snowball completed a solo match, restarted, charged and threw again. ENT checks followed six animated surfaces through the later deformation. The native JavaScriptCore host also exercised a synthetic 2D result preview. | These checks did not save or share media or enter a multiplayer room. |
| Android handheld | The five solo titles reached their native trial gates. A device capture confirmed corrected ENT geometry in step 4. Publisher WebView trials completed for Derby, Snowball and 8 Seconds using WebGL2. | ENT lost the WebGL context in the tested WebView, leaving no valid publisher result. A successful desktop run cannot replace a missing device baseline. |

## Refreshing the snapshot

`node android/catalog/discover.ts` prints a fresh ranking. After reviewing the public versions and controls, use `node android/catalog/discover.ts --write` to refresh the catalog. Review the entries, plan generation and optional adapters before running `node android/tools/prepare.ts --update-lock`. Review both changes together. Use `--check` for online verification without writes, `--ensure` to fill missing or invalid cached plans, or `--offline` to check an existing cache. Discovery stops for incomplete counts across linked cards, unknown engines, missing controller profiles, changed versions or changed solo availability. Check [profiles.ts](./profiles.ts), the launch steps, the title's `input` ([Input capabilities](../INPUT.md)) and the active-play signal before admitting a new revision. Re-run the checks above after refreshing.
