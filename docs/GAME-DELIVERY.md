# Device qualification and private game delivery

## What the game declares

Use `rendererRequirements` in `threert.json` for features the game needs to run.
Omit it for games that can use the host's default features. This desktop example
selects hybrid lighting and requires both clustered drawing and native ray queries.

```json
{
  "renderer": "hybrid",
  "rendererRequirements": { "requiredFeatures": ["meshlet", "hw-rt"] }
}
```

Use `["meshlet"]` if ray tracing is optional. A preference such as `prefer: ["webgpu"]`
can guide selection. Even `fallback: "best"` requires **one installed backend** to
satisfy every hard requirement. Unknown features stay unavailable until a backend
reports them. See [renderer negotiation](CAPABILITIES.md).

The project mode in `renderer` is `"webgpu"` by default. Use `"hybrid"` alongside
any `hybrid` settings. Standalone projects can also put the requirements object
directly in `renderer` and omit `rendererRequirements`. The CLI rejects duplicate
requirements. Use the separate fields shown above for GitHub projects because
library clients read `renderer` as a string.

Desktop hybrid builds and standalone mobile builds check requirements before
importing the game or any of its dependencies. Desktop entries can use
`WebGPURenderer` from `three/webgpu` or the explicit hybrid entry.

```ts
import { HybridRenderer } from "@threert/three/hybrid";

const renderer = new HybridRenderer();
await renderer.init();
```

A verified Meshlet build installs the pipeline at initialization when the renderer
still uses Three's standard pipeline. Explicitly assigned custom pipelines remain
in place. The presence of a constructor or an import tells the platform nothing
about whether the game can safely run without it. Declare any hard dependency in
the manifest. If offering a base version, test its code and assets independently.
In hosted catalogs, `renderer` identifies the source Web API. The Android player
checks `rendererRequirements` on the selected record before fetching the game.
Existing hosts still perform their input checks.

## Build and inspect the JavaScript

Run these commands from the checkout. Each reads the project's `threert.json`.

```sh
node cli/threert.ts build --project ./game --renderer hybrid --js-only --out ./out/game-js
node cli/threert.ts bundle --project ./game --release
node cli/threert.ts package --project ./game
```

| Command | Output | How it runs |
| --- | --- | --- |
| `build --js-only` | `out/game-js` with `sample.js`, `runtime.js`, `hud.js` and `app.json` | A matching desktop host runs the checks before loading the entry. Omit `--js-only` to build the executable for distribution. |
| `bundle` | `game/.threert/bundle` with `game.js`, `app.json` and project assets | Standalone Android and iOS shells run the checks in `game.js`. Use `build android` or `build ios` for the native app. |
| `package` | `game/.threert/package` with `files.json`, `index.html`, `game.js` and assets | [Library clients](PROJECTS.md) download the package and check requirements in the module before any game code runs. |

Standalone `app.json` stores the requirements object in `renderer` and binds it to
the script with `entryDigest`. The library's `files.json` keeps the `renderer` mode
and `rendererRequirements` separate. The private delivery tool below accepts full
desktop ZIPs, Android APKs and iOS IPAs. A JavaScript build alone cannot qualify
a device or supply a native host fingerprint.

## What a successful probe means

* `meshlet` checks WebGPU, WebAssembly initialization of the meshoptimizer modules
  used by Three r188, storage and compute limits, and an actual indirect draw into a
  16 by 16 target. The probe checks a green pixel and a validation error scope.
  An ordinary draw, timeout, missing API or replaced renderer fails qualification.
  Only the diagnostic and builds requiring Meshlet include this test.
* `hw-rt` on the desktop hybrid host requires enabled native ray queries, a
  compatible shader library and a mode that permits the pass. The library clients
  report it under the same conditions for `"renderer": "hybrid"` packages while
  their ray tracing setting is on. Standalone mobile apps and other raster titles
  do not offer it.
* A successful check covers this path on the tested host. Test game-specific
  geometry, frame time, memory, materials and animation separately. A pipeline
  can still use ordinary draws for individual objects.
* An installed game's bootstrap repeats the checks locally, including offline.
  If requirements fail, the game stays stopped. Requalify and request a different
  approved build after a driver, adapter, host or policy change.

## Trusted operator workflow

Run these commands at the repository root. Use an isolated staging directory and
keep it outside the public site's assets.

```sh
node cli/threert.ts build --project ./game --renderer hybrid --out ./out/game
node tools/game-delivery.ts probe ./out/game ./out/device.json
node tools/game-delivery.ts stage ./out/private ./high.zip ./mesh.zip ./base.zip
node tools/game-delivery.ts enroll ./out/private ./out/device.json ./out/device.secret
```

1. Build each tested variant from its own project manifest. For a desktop ZIP,
   archive the contents of the output directory at the root, including the
   executable, dependencies, `runtime.js`, `hud.js`, `sample.js`, `app.json` and game assets.
   The probe runs the trusted host with a separate diagnostic script. Run it on
   the actual device in the same operating mode as the game.
2. Stage the complete desired catalog, highest priority first. Omit variants
   that do not exist. Staging reads the archives, checks the entry digest
   against the app identity, version, build and renderer requirements, and
   hashes the complete package. The entry digest detects stale files. Verify
   publisher identity and platform signatures separately.
3. The first compatible package for each app ID wins. The platform, runtime
   fingerprint, backend and features must match. Fingerprints include r188 and
   the runtime script and, on desktop, the executable. Mobile fingerprints include
   the Three.js bundle and a build-time digest of the native host. Android hashes
   the DEX and shared libraries. iOS hashes the target, profile, shell source and
   native static library before signing. Qualify each OS and target separately.
   The shared matcher accepts console descriptors. These tools currently ingest
   desktop ZIPs, Android APKs and iOS IPAs. PS3 and Vita need their own builds.
4. Only a trusted lab or provisioning service should issue credentials from
   verified measurements. A probe result expires after 24 hours. The private
   staging directory contains `games/packages/<sha256>`, `games/catalog.json`
   and `games/devices/<sha256-of-token>.json`. Upload packages before replacing
   the catalog in the Worker's private `RELEASES` bucket. Preserve those paths.
   Keep public bucket access disabled. Provision the randomly generated token
   through a separate protected channel. Delete the old device record on
   revocation or replacement. The tools do not publish or deploy anything.
5. A bearer token identifies the provisioned record. Anyone holding a copy
   can use it until expiry or revocation. Hardware attestation, account binding
   and license enforcement belong to the distributor. The Worker accepts no
   device feature claims from request parameters.

### Mobile qualification

```sh
node tools/game-delivery.ts mobile-probe ./out/probe
node cli/threert.ts build android --project ./out/probe --release
node tools/game-delivery.ts probe ./probe.apk ./device.log ./out/device.json
```

Build the generated QA project using the same shell and build settings as the
game. Use the actual package path in the last command. For iOS use the packaged
device IPA. Capture the process log from a single controlled launch on the
target, with exactly one `THREERT_PROFILE` line. Verify its origin before
enrollment. A developer simulator build is a separate test environment.

## Private client API

Send `Authorization: Bearer <token>` over HTTPS to the trusted service.
The reference client accepts an origin, app ID, local token file and new output path.

```sh
node tools/game-delivery.ts download https://store.example.org com.example.game ./out/device.secret ./out/game.zip
```

* `GET /games` returns one selected build per compatible app. An empty array
  means this device has no compatible builds in the catalog.
* `GET /games/<id>` and `HEAD /games/<id>` check the current device record and
  catalog on every request. The ETag is the quoted package SHA-256. Pin it
  with `If-Match` for a full download. The reference client checks the bytes
  before creating the output file.
* Resume with a single `Range` and the same ETag in `If-Range` or `If-Match`.
  On 412 discard partial bytes and refresh the selection. Missing credentials
  return 401, expired or revoked credentials 403, and unavailable builds 404.
  Invalid server data fails closed. Keep game packages out of public
  `/releases/` and away from direct object URLs.

Run the focused regression suite with
`node --test cli/test/renderer.test.ts tools/runtime/test/delivery.test.ts site/games.test.ts`.
