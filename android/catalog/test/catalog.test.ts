import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { cards, detect, versionOf } from "../discover.ts";
import { validateManifestSchema, validateSplash, manifestToCatalogGame } from "../manifest.ts";
import { loadCatalogManifests, readSources } from "../sources.ts";
import { entriesLock } from "../../tools/plan-cache.ts";

test("every catalog game has one valid self-contained threert.json manifest and verified plan lock", () => {
  const gamesDir = join(import.meta.dirname, "..", "games");
  const portsDir = join(import.meta.dirname, "..", "ports");
  const meshyManifests = loadCatalogManifests(gamesDir);
  const portManifests = loadCatalogManifests(portsDir);
  assert.equal(meshyManifests.length, 2);
  assert.equal(meshyManifests[0].origin?.slug, "neon-coast-z2eikiyl4tnx", "Neon Coast is Meshy Land's first");
  assert.equal(portManifests.length, 2);

  const { catalog, hosted, manifests } = readSources();
  assert.equal(hosted.length, 4);
  // Lockdown, Neon Coast and Brick Siege lead the library; the rest follow by source.
  assert.deepEqual(catalog.games.map(g => g.slug),
    ["lockdown", "neon-coast-z2eikiyl4tnx", "brick-siege", "snowball-showdown-aziya2emdfxl", "open"]);
  const solo = hosted.filter(g => !g.roomRequired);
  assert.equal(solo.length, 4);

  const lock = entriesLock(hosted);
  assert.equal(lock.size, 4);

  for (const m of manifests) {
    assert.deepEqual(validateManifestSchema(m), []);
    if (m.origin?.mode !== "external-lobby") {
      assert.ok(m.origin?.playUrl && m.origin.entrySha256 && m.entry);
      if (m.origin.playUrl.includes(".meshy.art/")) {
        assert.equal(versionOf(m.origin.slug, m.origin.playUrl), m.origin.upstreamVersion);
      }
      assert.ok((m.quality?.gpu?.length ?? 0) >= 3, `${m.id} declares a multi-step GPU quality ladder`);
      assert.ok(m.trial === "guest" || m.trial?.boot?.length, `${m.id} declares a declarative or guest trial`);
    }
  }
});

test("featured titles lead the library in their order, from any source, and must be listed", () => {
  const root = mkdtempSync(join(tmpdir(), "threert-sources-"));
  const write = (featured: string[]) => writeFileSync(join(root, "sources.json"), JSON.stringify({ featured, sources: [
    { id: "a", kind: "included", default: true, games: [{ slug: "a1", title: "A1" }, { slug: "a2", title: "A2" }] },
    { id: "b", kind: "builtin", games: [{ slug: "b1", title: "B1" }, { slug: "b2", title: "B2" }] },
  ] }));
  try {
    write(["b2", "a2"]);
    const { catalog } = readSources(root);
    assert.deepEqual(catalog.games.map(g => g.slug), ["b2", "a2", "a1", "b1"]);
    assert.deepEqual(catalog.featured, ["b2", "a2"]);
    write(["c1"]);
    assert.throws(() => readSources(root), /features c1, which no source lists/);
    write(["a1", "a1"]);
    assert.throws(() => readSources(root), /Duplicate slug in catalog\/sources.json featured/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no legacy tuning scripts or game-specific conditionals remain in generic runtime, controls, trial or UI", () => {
  const androidRoot = resolve(import.meta.dirname, "../..");
  assert.equal(existsSync(join(androidRoot, "catalog/tuning")), false, "catalog/tuning directory deleted");
  assert.equal(existsSync(join(androidRoot, "catalog/profiles.ts")), false, "catalog/profiles.ts deleted");
  assert.equal(existsSync(join(androidRoot, "catalog/land.json")), false, "catalog/land.json deleted");

  const forbidden = /\b(demolition-derby|snowball-showdown|ent-neck|8-seconds|neon-coast|brick-siege|lockdown|PrevCar|NextCar|sb-touch)\b/;
  const genericFiles = [
    ...readdirSync(join(androidRoot, "runtime"))
      .filter(f => f.endsWith(".ts"))
      .map(f => join(androidRoot, "runtime", f)),
    join(androidRoot, "catalog/controls.ts"),
    join(androidRoot, "catalog/trial.ts"),
    join(androidRoot, "catalog/pad.ts"),
    join(androidRoot, "catalog/player.ts"),
    join(androidRoot, "ui/guide.ts"),
    join(androidRoot, "ui/art.ts"),
    join(androidRoot, "ui/library.ts"),
    join(androidRoot, "bench/reference.ts"),
    join(androidRoot, "tools/plan.ts"),
    join(androidRoot, "tools/prepare.ts"),
  ];

  for (const file of genericFiles) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, forbidden, `game-specific leak in ${file}`);
  }
});

test("discovery helpers parse Next flight cards and detect Three.js vs Unity bundles", () => {
  const html =
    '<a href="/games/alpha-1">A</a><a href="/games/beta-2">B</a>' +
    '<script>self.__next_f.push([1,"{\\"slug\\":\\"alpha-1\\",\\"genre\\":\\"arcade\\",\\"playersLast7Days\\":12}"])</script>' +
    '<script>self.__next_f.push([1,"{\\"slug\\":\\"beta-2\\",\\"genre\\":\\"racing\\",\\"playersLast7Days\\":40}"])</script>';
  assert.deepEqual(cards(html), [
    { slug: "beta-2", players: 40 },
    { slug: "alpha-1", players: 12 },
  ]);
  assert.equal(detect("createUnityInstance()"), "unity");
  assert.equal(detect("__THREE__; THREE.BufferGeometry; THREE.WebGPURenderer"), "webgpu");
  assert.equal(detect("__THREE__; THREE.BufferGeometry; THREE.WebGLRenderer"), "webgl");
});

test("a title's splash passes to the catalog record; the ThreeRT mark needs nothing", () => {
  const base = { id: "com.example.g", name: "G", version: "1", entry: "index.js", input: { gamepad: { needs: ["input.buttons"] } } };
  assert.equal("splash" in manifestToCatalogGame(base as any, "s"), false);
  assert.equal("splash" in manifestToCatalogGame({ ...base, splash: "threert" } as any, "s"), false);
  const own = { image: "title.png", background: "#000000", fit: "cover" as const };
  assert.deepEqual(manifestToCatalogGame({ ...base, splash: own } as any, "s").splash, own);
  assert.deepEqual(validateSplash(own), []);
  assert.match(validateSplash({ background: "#12345" }).join(), /splash.background/);
});

test("menuBindings are checked like bindings and need pointer-lock aim", () => {
  const base = { id: "com.example.g", name: "G", version: "1", entry: "index.js", input: { gamepad: { needs: ["input.buttons"] } } };
  const controls = (c: object) => validateManifestSchema({ ...base, controls: c }).join("\n");
  assert.doesNotMatch(controls({ aim: "relative", menuBindings: { a: "Enter", up: "ArrowUp" } }), /menuBindings/);
  assert.match(controls({ aim: "pointer", menuBindings: { a: "Enter" } }), /menuBindings needs aim: "relative"/);
  assert.match(controls({ aim: "relative", menuBindings: { z: "Enter" } }), /menuBindings has unknown button z/);
});

test("a ramped key binding names its key and a ramp of up to two seconds", () => {
  const base = { id: "com.example.g", name: "G", version: "1", entry: "index.js", input: { gamepad: { needs: ["input.buttons"] } } };
  const bind = (left: unknown) => validateManifestSchema({ ...base, controls: { bindings: { left } } }).join("\n");
  assert.doesNotMatch(bind({ key: "KeyA", ramp: .4 }), /bindings/);
  assert.match(bind({ key: "KeyA", ramp: 0 }), /left\.ramp must be seconds/);
  assert.match(bind({ key: "", ramp: .4 }), /left\.key must be a non-empty key code/);
  assert.match(bind({ key: "KeyA", ramp: .4, click: "#go" }), /one of click, touch or key/);
});
