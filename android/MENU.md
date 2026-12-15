# Game menu

ThreeRT has one native game menu for every handheld. On a dual-screen handheld such as the Retroid Pocket Duo, it stays on the second screen. On a single screen, it opens as a side sheet over the game. Touch is the main way to use it. A controller or keyboard can drive it too. Games need no changes: the shell adapts each page with standard DOM events.

| Device | In the library | In a game |
|---|---|---|
| Dual screen | The second screen shows **Library**, **Sources** and **Settings** beside the main screen's library. | The second screen shows **Touchpad**, **Controls**, **Stats** and **Console**. |
| Single screen | The main screen's library | A side sheet with **Keys**, **Controls**, **Stats** and **Console**. Keys appears once the game's source names keys. |

New tools, such as in-app creation, join as further pages on the menu's rail.

## Opening the menu

In a game, press **Back**, **L3** or the controller's menu button.

- On a single screen, the sheet slides in from the right. The game stays in view beside it and keeps running. You can also tap the ThreeRT mark in the top-right corner. Tap the dimmed game, press **B** or tap **×** to close the sheet.
- On a dual-screen handheld, the menu is always on the second screen and touch works at any time. **Back**, **L3** or the menu button hands it the controller, and a hint appears on the main screen. **B** gives the controller back to the game.

The second screen's window never takes focus, so touching it does not take the controller from the game.

| Key | In the menu |
|---|---|
| D-pad, left stick, arrow keys | Move the focus ring |
| **A**, Enter, Space | Press the focused control |
| **LB** and **RB** | Previous and next page |
| **B**, Back, **L3**, Start, Escape | Close the menu or give the controller back |

The header has **Pause**, **Restart** and **Library**. Pause stops the game; closing the sheet resumes it. It is not offered during a benchmark. **Library** asks for a second press before it leaves the game. Holding Select still returns to the library directly.

## Library and sources

ThreeRT is the player. Sources supply titles, as a package source does for a package manager. **Meshy Land** is an included source: it ships with the app, so the library is full on first launch and needs no setup. The offline sample comes from the **ThreeRT** source, and **Open project** from **This device**. Every title shows its source on both screens.

On a dual-screen handheld, the second screen in the library has three pages.

- **Library** filters by source and lists titles under their source. The list scrolls and flings like an Android list, and only visible rows are drawn, so a source can list many titles. The current source's heading stays at the top. Tap a title to select it on the main screen, and tap it again to play. The bar below shows the selected title with **Play**, **Benchmark** and the launch settings. Selections on either screen appear on the other.
- **Sources** lists each source with its kind (Included, Built in or Local), address, title count and last update. Tap a source to see only its titles.
- **Settings** holds the launch quality and render height that the main screen's header also changes.

`build.ts` writes the sources into `catalog.json`.

```json
{
  "sources": [
    {"id": "meshy.land", "name": "Meshy Land", "kind": "included", "url": "https://meshy.land/",
     "updated": "Dec 13, 2026", "collection": "Most played this week", "description": "…"},
    {"id": "threert", "name": "ThreeRT", "kind": "builtin", "description": "…"},
    {"id": "device", "name": "This device", "kind": "local", "description": "…"}
  ],
  "games": [{"slug": "…", "title": "…", "source": "meshy.land"}]
}
```

A catalog without `sources` reads as one source named by its `provider` field.

Each feed row shows a 2:1 cover beside the title. Each source card shows a fan of its first three covers. A cover is the same print as the title's tile on the main screen. The library guest paints each cover once at 256 × 128 and posts it as a JPEG; the menu keeps it for the rest of the session. Until a cover arrives, a wash in the genre's tint holds its place.

## Pages in a game

| Page | Contents |
|---|---|
| Touchpad (second screen) | A laptop-style touchpad with **Click** and **Right click**, and a column of keycaps for the keys found in the game's source |
| Keys (sheet) | The same keycaps in a grid. Touch to hold a key. With the controller, **A** taps the focused key. |
| Controls | How to start, then each controller button and its action |
| Stats | Frame rate, frame time, script CPU, GPU, render height, display target and thermal state, with a 10-second frame time chart. Hitches are marked against the display target. |
| Console | The page's `console` output with timestamps. Filter by warnings or errors, or clear it. A dot on the rail marks new warnings or errors. |

The menu remembers the last page for each title, separately for the second screen and the sheet. While a title loads, the menu shows Controls.

### Touchpad gestures

The pointer appears on the main screen while you use the touchpad and fades after a few seconds.

| Gesture | Result |
|---|---|
| Slide one finger | Move the pointer. Faster movement travels farther. |
| Tap | Click |
| Tap, then slide | Drag with the left button |
| Two-finger slide | Scroll |
| Pinch | Zoom, sent as a Ctrl + wheel event as on a laptop trackpad |
| Two-finger tap, or **Right click** | Right click |
| Hold **Click**, slide another finger | Drag |

When the page locks the pointer, the touchpad becomes a look surface and shows a crosshair. Movement is sent as `movementX`/`movementY`. To leave, tap **Esc Release** at the top right of the pad. It sends Escape, as a browser does.

## How the shell adapts a page

- **Pointer and wheel events.** The touchpad drives a virtual mouse with `pointerover`, `pointermove`, `pointerdown`, `pointerup`, `click`, `dblclick`, `contextmenu` and `wheel`, and the matching mouse events. Events go to the element under the pointer and honour pointer capture and pointer lock.
- **Key scan.** The shell reads the JavaScript files the game loads. It looks for `KeyboardEvent.code` literals such as `'KeyM'` and single-character `.key` comparisons. Keys already mapped to the controller are left out, and up to 18 keys are offered. Three.js and its add-ons are skipped. **Shift**, **Ctrl** and **Alt** apply to the keys and clicks that follow.
- **Console capture.** `console.log`, `info`, `warn`, `error` and `debug` are forwarded in batches. The original console still runs.

## Architecture

The Java half is in `app/src/dev/threert/play/menu`. The guest half is `runtime/companion.ts`, installed in every game realm.

| Part | Role |
|---|---|
| `Menu` | The controller. Owns the model (mode, catalog, keys, console, stats), picks the host and routes the controller while the menu holds it. |
| `SecondScreen`, `Sheet` | The hosts: a non-focusable `Presentation` on the second display, or a side sheet with a scrim, corner handle and hints on the main screen |
| `MenuView` | The menu itself: rail, header and pages, the same for both hosts |
| `Rail`, `Nav` | The navigation rail and key navigation. `Nav` moves a focus ring between `Nav.Target`s by geometry. Composite controls move inside themselves first. |
| `Catalog`, `Feed`, `LibraryPages` | Sources, the virtualized feed and the library pages |
| `Touchpad`, `KeyDeck`, `Legend`, `PerfView` | The game pages |
| `Theme`, `Widgets` | The palette, type, mark, icons and controller glyphs, and the shared buttons, chips, segmented control, stepper and scroll pane |
| `Cursor` | The pointer overlay on the main screen. It never takes input. |
| `KeyScan`, `Console`, `Stats` | Source key scan, console ring buffer and lock-free frame samples |

The menu talks to the game and the library through the existing bridge.

| Direction | Message |
|---|---|
| Game → menu | `{type: "companion", console: [[level, text], ...], dropped}`, `{type: "companion", pointerLock}` |
| Menu → game | `{type: "companion", op: "pointer", phase, x, y, dx, dy, buttons, button, locked}`, `op: "wheel"`, `op: "key"` |
| Library → menu | `{type: "focus", index, slug, quality, resolution, busy, message}` after each change; `{type: "cover", slug, image}` (base64 JPEG) for each title listed in the boot's `covers` |
| Menu → library | `{type: "set", selected, quality, resolution}`. Play and Benchmark are sent as the **A** and **Y** buttons. |

Pointer coordinates use the 960 × 540 logical space of the main screen and are scaled to the page's `innerWidth` and `innerHeight`.

## Using it as a template

To port a desktop three.js app, start with the page as it is. The touchpad and keycaps cover mouse-and-keyboard input, and the menu needs nothing from the page. Add a [catalog profile](catalog/README.md) for controller bindings. Keys bound there leave the keycaps, and the bindings appear on the Controls tab.

To add a page, give it an id in `MenuView.items()`, build its view in `MenuView`, and implement `Nav.Target` on its controls for key navigation. To ship your own titles, add a source to the catalog and set `source` on its titles. To change the look, edit `Theme`.

## Switches and checks

```sh
adb shell am force-stop dev.threert.play
adb shell am start -n dev.threert.play/.MainActivity --es dual off   # menu as a sheet on the main screen
adb shell am start -n dev.threert.play/.MainActivity --es dual on    # back to the second screen
```

The setting persists.

```sh
timeout 40 node --test --test-force-exit android/tests/companion.test.ts
bash android/tests/jvm.sh
```

## Cost

The second screen shares the GPU with the game. The previous version of the deck, which also mirrored the page's controls, was measured with `bench/run.py` at a fixed 720p, `handheld` variant, two 12-second rounds per title, on a Retroid Pocket Duo Lite on 2026-12-15.

| Title | Second screen | Average FPS | P95 ms | Script p50 ms | GPU p50 ms |
|---|---|---|---|---|---|
| Candy | on | 35.8 | 44.2 | 11.6 | 27.2 |
| Candy | off | 36.7 | 42.9 | 11.2 | 27.5 |
| Derby | on | 30.4 (one round) | 54.7 | 17.3 | 28.2 |
| Derby | off | 25.3, 31.0 | 72.1, 49.8 | 18.9, 16.9 | 38.1, 27.1 |

Candy was about 2 % slower with the second screen. The two rounds without it differ by 1.3 %. The Derby rounds vary more than the difference. The second Derby round with the second screen was rejected because the controls were touched during the measurement. The current menu has not been measured again.

## Limitations

- There is no text entry in the menu. Pages that need typing still need an on-screen or physical keyboard.
- Two-finger scroll, pinch, the pointer-lock look mode and **Esc Release** have not been checked on the device. `adb input` cannot send multi-touch, and a title that requests pointer lock was not tested. The guest side has unit tests.
- The key scan finds literal key names. Keys built at run time, or read from `keyCode`, are not found.
- On a single screen the menu is not available in the library, where the main screen's library already holds the same settings.
