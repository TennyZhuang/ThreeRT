# Adaptive rendering on Android

Use **Select** to change graphics in the library. On a single screen, press **X** to see all three choices and tap one. On a dual-screen device, open **Settings** on the second screen. **Y** measures the current selection. Stats reports measured performance.

| Preference | Rendering policy | If a reviewed profile is available |
| --- | --- | --- |
| Auto (default) | Adapts resolution, scene detail and pacing to the workload. | Starts with that revision's recommended visual settings. |
| Quality | Preserves more detail and gives each frame more rendering time. | Uses the quality settings. |
| Performance | Favors smoother motion and sheds more incidental detail under load. | Uses the performance settings. |

All three work without a profile. Native catalog entries then use the general mobile preset and adaptive renderer. The player retains a 720p internal ceiling and a stable logical viewport for the game and HUD. Developer launches can override the ceiling. A saved `pace30` or `original` selection migrates to Quality, `pace60` or `performance` to Performance, and other legacy values to Auto.

The adaptive controls apply to native catalog entries running with handheld tuning. The offline sample, local files and publisher browser path have different launch options.

## What changes automatically

[FrameBudget](app/src/dev/threert/play/FrameBudget.java) observes CPU work, asynchronous GPU timestamps, missed display deadlines and thermal state. Internal budgets guide scheduling. Auto starts at 30 Hz and can move to 60 Hz with sustained headroom. Quality requests 30 Hz. Performance requests 60 Hz subject to thermal and refresh limits. These are internal preferences and imply no frame rate certification.

Low-memory devices start at most at 414p for Auto and Quality, or 324p for Performance. Sustained GPU misses can take the internal height below 324p, down to 288p for Quality or 270p for Auto and Performance. A CPU stall alone cannot trigger these steps. Resolution increases need spare capacity in multiple windows. Pacing does not rescale the game's clock or interpolate frames.

The [composition hook](runtime/composition.ts) checks eligibility before replacing a display pipeline. For the [single-view path](runtime/budget.ts) the active output graph must reference one live perspective color pass with color and velocity outputs. The scene must contain at least 500,000 submitted triangles, or 150,000 triangles across at least 100 mesh objects, counting instances. This estimate precedes view culling. Multiple live scene passes, XR, custom viewports, override materials and offscreen pipeline calls retain the source presentation path. Existing title adapters for 8 Seconds and ENT remain separate.

For an eligible heavy frame ThreeRT renders the original camera and scene directly to color. This trades the full post-processing chain, dynamic shadows and environment lighting for lower bandwidth. Some reflections update infrequently or freeze after the first capture. The draw path uses projected size, cluster and instance visibility, simpler lighting and tone mapping, bounded particle overdraw and a small effect warmup. Very complex procedural base layers on opaque vertex-colored meshes may use the vertex palette under the existing upper layer, mask and emission. [Scene pressure](runtime/pressure.ts) adjusts detail thresholds in steps as the frame interval changes. These choices can alter small props, reflections, glow, fog, surface detail and fine edges. Check a moving view before adopting a profile.

## Register a reviewed visual profile

1. Start with a verified catalog entry. Check the generic renderer using the developer-only `generic` benchmark. Keep input, clocks, the camera, simulation and collisions in the original game.
2. If measurements justify an override, add a [manifest](catalog/tuning/profiles.json) record with the exact entry SHA-256, recommended choice (`auto`), and renderer presets for `quality` and `performance`. A new catalog revision gets the generic path until reviewed. The entry digest in the module plan must also match. A changed download still fails verification.
3. Provide a factory in `catalog/tuning/<adapter>.ts` and register it in the [desktop harness](catalog/tuning/index.ts). The build packages each factory separately. The Android host loads only the selected revision. The [player](catalog/player.ts) verifies the match and supplies optional [renderer hooks](runtime/policy.ts). Keep game identifiers, shader predicates and object names in the adapter. The shared renderer does not import the registry.
4. Prefer small display limits. For example, [Neon Coast](catalog/tuning/coast.ts) uses the quality visual settings in Auto with adaptive pacing. The performance settings cull smaller details more aggressively. Both keep the live emission intensity on the [facade](catalog/tuning/facade.ts). A zero refresh rate keeps the first environment capture. Review lights, obstacles, track markers and the HUD during motion.
5. For build-time metadata or optional syntax edits, use [catalog preparation](catalog/tuning/prepare.ts). The planner checks the base program and the extended program separately. The build ships the extra edits in the matching adapter only. Bypassing an adapter keeps the base plan intact. Review changes to [plan digests](catalog/plans.sha256) before packaging.
6. Compare the same scene with the [benchmark runner](bench/USAGE.md). Capture SurfaceFlinger presents with `--display`. Check frame intervals, actual resolution and gameplay activity. A short drive cannot establish sustained thermal performance.

For projects with editable source, the optional [handheld SDK skill](../.agents/skills/threert-handheld/SKILL.md) shows how to rate-limit a pure HUD paint function. Obtain `ThreeRT.extensions.get("handheld")?.hooks.hudUpdater` once and call the returned updater from the existing loop. Keep input, timers and state updates outside that function. Neon Coast loads its verified publisher module without a HUD or gameplay rewrite.
