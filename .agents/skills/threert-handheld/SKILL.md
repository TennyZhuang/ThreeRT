---
name: threert-handheld
description: Integrate ThreeRT Android HUD updates in editable games and tune Auto, Quality and Performance with external visual profiles. Use for Retroid gameplay performance, catalog profiles and manual SDK integration.
---

# ThreeRT handheld tuning

Work from the ThreeRT repository root. Keep controls, clocks, scoring, collisions, physics steps and simulation updates at their original cadence.

## Choose the integration point

- For verified modules, measure Auto and the developer-only `generic` baseline. Compare actual resolution, cutovers and layer presents on multiple device tiers. Verify moving scenes and a fixed-resolution reference separately.
- Keep per-game tuning in that project's `threert.json`. Follow [the shared quality contract](../../../android/HANDHELD.md#one-quality-contract). Put the verified entry digest in `origin.entrySha256`, then review the dependency graph and plan lock. Use the existing `quality.gpu` and `quality.cpu` steps across devices. Do not add model overrides, adapter scripts, parallel config files or title predicates to the host. Prefer reversible display changes. Check obstacles, opponents, lighting and actionable UI in motion.
- A game can subscribe to immutable `ThreeRT.quality.onChange` snapshots. Consume the active step values directly. Avoid re-declaring counts in game code when the manifest sets the ladder. If a new generic operation is needed, verify it with structurally different inputs, including a case that must fall back.
- For editable source, separate pure presentation work from simulation and event handling. Prefer updating a retained label over redrawing a whole bitmap. The `pocket` extension supplies retained controls in local projects. A catalog game normally uses its own DOM HUD.

## Limit work in the existing frame loop

Wrap the expensive, side-effect-free HUD draw once during initialization. Never wrap the entire animation callback. Input, pause, navigation and actionable warnings should respond immediately.

```js
const sdk = globalThis.ThreeRT?.extensions;
const handheld = sdk?.get("handheld")?.hooks;
const label = sdk?.get("pocket")?.hooks.label(36, 24, 180, 32, "");
function paintSpeed(kmh) {
  const text = Math.round(kmh) + " km/h";
  if (label) label.setText(text);
  else document.querySelector("#speed").textContent = text;
}
const drawSpeed = handheld?.hudUpdater?.(paintSpeed, 12) ?? paintSpeed;
```

Adapt the selector or label to the project. Call `drawSpeed(currentSpeed)` from the existing draw step. Use `drawSpeed.invalidate?.()` before the next call on a reset or screen transition. Throttle expensive minimap calculations inside the wrapped drawing function. Keep values read by logic, accessibility or benchmark activity checks current. No additional timer or animation loop is required.

## Verify

Check labels at the original 960 by 540 logical coordinates. Run `npm --prefix android test` and use `android/ui/preview.ts` for launcher changes. Compare moving scenes on the Mac before grouping device checks into one signed preview. Follow the device-specific display and cooldown guidance when available.

For a Retroid catalog test, use `python3 -B android/bench/run.py --preview -s SERIAL --games GAME --variants auto pace30 pace60 --heights 720 --rounds 1 --display --battery --cooldown 10 --timeout 210 --warmup 1000 --duration 10000`. Substitute the selected device and game alias. The last two CLI variants correspond to Quality and Performance. Avoid frame rate claims based on a target. Report SurfaceFlinger FPS and frame intervals, effective resolution, real gameplay evidence and any visual tradeoffs. Inspect `activitySamples` for stopped clocks. Include the whole trial and distinguish parked or post-race frames from motion.

## Check an editable game before release

Use the game’s `threert.json` for standalone defaults. Subscribe to live `gpu` and `cpu` steps when provided. Avoid duplicating tier counts, per-device branches or label comparisons in game code. The catalog holds the reviewed release snapshot. Run `node android/tools/check-quality.ts PATH_TO_GAME` from the ThreeRT root to detect drift. Compare both directions of a quality switch, including restore after a downgrade. Verify that a change in display height alone does not rebuild shaders or reset a simulation.
