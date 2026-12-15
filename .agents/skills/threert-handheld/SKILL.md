---
name: threert-handheld
description: Integrate ThreeRT Android HUD updates in editable games and tune Auto, Quality and Performance with external visual profiles. Use for Retroid gameplay performance, catalog profiles and manual SDK integration.
---

# ThreeRT handheld tuning

Work from the ThreeRT repository root. Keep controls, clocks, scoring, collisions, physics steps and simulation updates at their original cadence.

## Choose the integration point

- For verified catalog modules, start with Auto. Its engine policy in `android/runtime/budget.ts` checks the actual scene and postprocessing graph. Auto uses a matching profile's recommendation and falls back to general adaptive rendering. Use the developer-only `generic` variant to isolate the latter.
- Register each reviewed entry SHA-256, Auto recommendation and manual presets in `android/catalog/tuning/profiles.json`. Put measured overrides in its own factory beside the manifest and register it in `android/catalog/tuning/index.ts` for desktop checks. Follow `android/HANDHELD.md`. Keep content identifiers and shader or mesh predicates outside the shared runtime. Pick incidental objects by exact name only after checking the scene and a moving view. Avoid route markers, obstacles, opponents and interactive props. A new revision should inherit the generic policy until reviewed.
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

For a Retroid catalog test, use `python3 -B android/bench/run.py --preview -s SERIAL --games coast --variants auto pace30 pace60 --heights 720 --rounds 1 --display --battery --cooldown 10 --timeout 210 --warmup 1000 --duration 10000`. Substitute the selected device and trial. The last two CLI variants correspond to Quality and Performance. Avoid frame rate claims based on a target. Report SurfaceFlinger FPS and frame intervals, effective resolution, real gameplay evidence and any visual tradeoffs. Inspect `activitySamples` for stopped clocks. Include the whole trial and distinguish parked or post-race frames from motion.
