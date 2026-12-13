import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cards, detect, home, versionOf } from "../discover.ts";
import { profiles } from "../profiles.ts";

const flight = (data: string) => "<script>self.__next_f.push(" + JSON.stringify([1, data]) + ")</script>";

test("ranking deduplicates genre cards, checks missing data, and is deterministic on ties", () => {
  const card = (slug: string, players: number | null) => ({ slug, genre: "sports", title: 'a } " b', playersLast7Days: players });
  const data = JSON.stringify([card("z", 23), card("b", 23), card("b", null), card("x", null), card("k", 55)]);
  const links = ["z", "b", "x", "k"].map(slug => '<a href="/games/' + slug + '"></a>').join("");
  const html = links + flight(data.slice(0, 13)) + flight(data.slice(13));
  assert.deepEqual(cards(html), [
    { slug: "k", players: 55 }, { slug: "b", players: 23 }, { slug: "z", players: 23 }, { slug: "x", players: null },
  ]);
  assert.throws(() => cards(html + '<a href="/games/extra"></a>'), /Incomplete catalog/);
  assert.throws(() => cards(html + flight(JSON.stringify(card("z", 13)))), /Inconsistent/);
  assert.throws(() => cards(html + flight(JSON.stringify(card("z", -1)))), /Invalid player count/);
});

test("engine markers distinguish WebGPU, dual builds, WebGL and Unity", () => {
  const core = "window.__THREE__ THREE.BufferGeometry THREE.WebGLRenderer";
  assert.equal(detect("createUnityInstance"), "unity");
  assert.equal(detect("THREE.WebGPURenderer"), undefined);
  assert.equal(detect(core), "webgl");
  assert.equal(detect(core + " THREE.WebGPURenderer"), "webgpu");
});

test("snapshot ranks five verified listings separately from substitutes with stable, versioned URLs", () => {
  const snapshot = JSON.parse(readFileSync(new URL("../land.json", import.meta.url), "utf8"));
  assert.equal(snapshot.games.length, 5);
  assert.equal(snapshot.metric, "playersLast7Days");
  assert.equal(snapshot.source, home);
  const entries = [...snapshot.games, ...snapshot.supplemental];
  assert.equal(new Set(entries.map(g => g.slug)).size, entries.length);
  for (const [i, game] of entries.entries()) {
    assert.equal(game.rank, i + 1);
    if (i) assert.ok(game.players <= entries[i - 1].players);
    assert.equal(game.pageUrl, home + "games/" + game.slug);
    assert.equal(versionOf(game.slug, game.playUrl), profiles[game.slug].version);
    assert.equal(game.roomRequired, profiles[game.slug].trial === "room");
    assert.deepEqual(game.controls, profiles[game.slug].controls);
    assert.equal(game.hint, profiles[game.slug].hint);
    assert.equal(game.start, profiles[game.slug].start);
    assert.ok(new URL(game.entry, game.playUrl).href.startsWith(new URL(".", game.playUrl).href));
    assert.match(game.entrySha256, /^[a-f0-9]{64}$/);
    assert.throws(() => versionOf(game.slug, game.playUrl + "?other"));
    assert.throws(() => versionOf(game.slug, game.playUrl.replace("meshy.art", "meshy.art.example")));
  }
  assert.ok(entries.slice(0, 6).filter(g => !g.roomRequired).length >= 5);
});
