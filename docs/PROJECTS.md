# Open a GitHub project in ThreeRT

ThreeRT for macOS, Windows, iPhone and Android plays three.js projects straight from GitHub. A repository qualifies when its root
has a `threert.json` that names a published **package**: the built page, ready to download. The app reads the
manifest, downloads the package once, checks every file against its SHA-256 and plays it on the native renderer,
with hardware ray tracing for projects that ask for it. [EdinburghRT](https://github.com/threert/EdinburghRT) is
the reference project.

```
threert://github.com/<owner>/<repo>
```

Open that link (or paste the repository address into **Add from GitHub** in the app) to add a project. A web page can
offer the same link as an "Open in ThreeRT" button next to its browser version.

## threert.json

The same file configures [`threert` app builds](../cli/README.md). The fields the clients read:

| Field | |
| --- | --- |
| `name`, `id`, `version`, `build` | As for any `threert` project. `version` is shown in the library. |
| `description` | One or two sentences for the library card, up to 400 characters. |
| `entry` | The game's TypeScript or JavaScript entry. |
| `root` | The folder the page is served from, relative to the repository. Default: the repository root. `fetch("/scene/a.bin")` in the game reads `<root>/scene/a.bin`. |
| `html` | The page's markup and styles: a canvas host, a HUD, key hints. Optional; the default is an empty black page. |
| `assets` | The folder the game loads at run time. It must be inside `root`. |
| `renderer` | `"webgpu"` (default): three.js `WebGPURenderer` on the native renderer. `"hybrid"`: the same renderer with ThreeRT's hardware ray-traced shadows, reflections and indirect light where the GPU has ray queries, and raster elsewhere. |
| `hybrid` | Settings for `"hybrid"`: `quality`, `effects`, `raySampling`, `denoiser`, `upscaler`, `renderScale`, `reflectionMode`, `reflectionSamples`, `reflectionBounces`, `diffuseBounces` (1–4), `maxShadowLights` (1–11), `coverageRepair` and `irradianceProbes` (boolean), `maxTransparentLayers`, `maxTransmissionCrossings`, `ambientOcclusion`, `reflections`, `globalIllumination` ([webgpu/HYBRID.md](../webgpu/HYBRID.md)). |
| `resolution` | The tallest drawable the project wants: 720 (default), 1080 or 1440. Players can cap it lower. |
| `poster` | A 16:9 or wider picture for the library, relative to the repository or an `https` address. |
| `web` | The browser version, if any (`https`). The app links to it. |
| `package` | Where the package is published (`https`): a folder URL ending in `/`, or the address of its `files.json`. |
| `input` | The ways the project can be played and what each needs ([android/INPUT.md](../android/INPUT.md)). `keyboard` (`"needs": ["input.text", "input.pointer"]`): the page with its own keys and mouse, as on the Mac and Windows. `touch` (`"needs": ["input.touch"], "controls": "page"`): the page shows its own touch controls when `(pointer: coarse)` matches, as on iPhone; `"direct"` if taps and drags on the scene are the game. `gamepad` only if the page reads a controller itself. A client plays a scheme the project declares for what it has, and draws no controls of its own: a project that declares no `touch` says so on iPhone instead of opening. Without `input`, a project opens in the device's own mode. |

EdinburghRT's manifest:

```json
{
  "name": "EdinburghRT",
  "id": "app.threert.edinburgh",
  "version": "1.0.0",
  "build": 1,
  "description": "Walk the Royal Mile past St Giles' Cathedral, ray traced …",
  "root": "viewer",
  "entry": "viewer/main.ts",
  "html": "viewer/threert.html",
  "assets": "viewer/scene",
  "renderer": "hybrid",
  "hybrid": { "quality": "balanced", "effects": "world", "raySampling": "sobol", "denoiser": "temporal", "renderScale": 0.75 },
  "resolution": 1080,
  "poster": "docs/royal-mile.webp",
  "web": "https://edinburgh.threert.app/play/",
  "package": "https://edinburgh.threert.app/threert/",
  "input": {
    "touch": { "needs": ["input.touch"], "controls": "page" },
    "keyboard": { "needs": ["input.text", "input.pointer"] }
  }
}
```

## Build the package

```sh
node <ThreeRT>/cli/threert.ts package --project .        # writes .threert/package
```

| File | |
| --- | --- |
| `index.html` | The `html` file, or an empty page |
| `game.js` | The entry and everything it imports, as one ES module. `three`, `three/webgpu`, `three/tsl` and the addons the runtime ships come from the app, not the bundle. Top-level `await` works; the entry must not `export`. Up to 32 MiB. |
| `<assets>/…` | The asset folder, at the same path below `root` as in the repository |
| `files.json` | Every file with its size and SHA-256, the renderer and its settings, and the page's module plan |

`files.json` (format 1):

```json
{
  "format": 1, "name": "EdinburghRT", "id": "app.threert.edinburgh", "version": "1.0.0",
  "renderer": "hybrid", "entry": "game.js", "html": "index.html", "resolution": 1080,
  "hybrid": { "quality": "balanced" },
  "modules": { "game.js": { "sha256": "…", "length": 15312, "edits": [] } },
  "files": { "game.js": { "bytes": 15402, "sha256": "…" }, "scene/streets.bin": { "bytes": 52428800, "sha256": "…" } }
}
```

## Publish it

Upload the folder to any static `https` host, all on one origin: GitHub Pages, Cloudflare R2 or Workers, S3. Then
set `package` to its address and push `threert.json`. The app reads `threert.json` from the default branch
(`raw.githubusercontent.com/<owner>/<repo>/HEAD/threert.json`), so a project is live as soon as both are up.

- Serve every file exactly as listed. A file whose digest differs is refused, and the project does not start.
- Files may be compressed in transit (`Content-Encoding: br` or `gzip`); the digest is of the decoded bytes.
  `bytes` in `files.json` stays the decoded size (what the player keeps). The app shows the download size by asking
  the host: a `HEAD` for each file with `Accept-Encoding: gzip, deflate, br`, whose `Content-Length` is what the file
  moves. Serve large files pre-compressed with a `Content-Length` (R2 objects stored with `Content-Encoding` do) so
  the size is exact; a file compressed on the fly, with no length, counts at its full size and the size shows as "≈".
- To update, publish the new folder and its `files.json`. When a player presses Play, the app compares `files.json`
  with its installed copy and downloads only the files that changed.
- The page fetches only from the package's origin. It cannot load other sites, so keep every file in the package.

## What the page runs in

The package plays in the same native page as the Meshy Land titles on Android: JavaScriptCore with a browser-shaped
DOM, `WebGPURenderer` on Metal (macOS, iPhone), Direct3D 12 / Vulkan (Windows) or Vulkan (Android), and the HTML of `index.html` in a web view
over the game ([android/README.md](../android/README.md)).

- **Keyboard and mouse.** `keydown`/`keyup` with `code` and `key`, pointer events from the mouse, `wheel`, and
  `requestPointerLock()` for mouse look (`movementX`/`movementY` while locked; Esc releases it). Game controllers
  play Meshy Land titles through their control profiles; packages get the keyboard and mouse for now
  (`navigator.getGamepads()` is empty).
- **Touch (iPhone, iPad, Android).** Pointer events with `pointerType: "touch"` and one `pointerId` per finger, and
  `matchMedia("(pointer: coarse)")` matches. The page draws its own touch controls, as EdinburghRT does (left thumb
  walks, right thumb looks).
- **Ray tracing switch.** For `"hybrid"` projects the window has a ray tracing switch (⌘T on the Mac). It turns
  the ray-traced passes off and on; the game does not need to handle it. On iPhone it takes
  an iPhone 15 Pro or later (hardware ray queries); older iPhones draw raster. On Android it is on the game menu's
  **Stats** page and takes Vulkan ray queries (`VK_KHR_ray_query`: Snapdragon 8 Gen 2 / Adreno 740 or later). A
  handheld traces shadows only (one sample, at most two lights) at 540p, whatever the project's `hybrid` block asks
  for: on the AYN Thor EdinburghRT runs at about 15 fps that way, and at under 1 fps with reflections, indirect
  light and ambient occlusion.
- **Size.** The page is a 960 × 540 CSS-pixel stage scaled to the window, 16:9 with bars if needed. The drawable is
  up to `resolution` pixels tall.
