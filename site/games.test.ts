import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "./worker.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const token = "a".repeat(64);
const deviceKey = "games/devices/" + sha(token) + ".json";
const high = { id: "org.game.demo", version: "1", build: 1, platform: "windows", runtime: "host1",
  backend: "webgpu", renderer: { requiredFeatures: ["meshlet"] }, sha256: sha("high"), format: "zip" };
const base = { ...high, renderer: {}, sha256: sha("base") };
const renderer = { id: "webgpu", installed: true, priority: 80, paradigm: "raster", features: ["meshlet"] };
const device = { platform: "windows", runtime: "host1", expiresAt: Date.now() + 60000, renderers: [renderer] };

test("the catalog and every package request recheck the private device record", async () => {
  const objects = new Map([
    [deviceKey, JSON.stringify(device)], ["games/catalog.json", JSON.stringify([high, base])],
    ["games/packages/" + high.sha256, "high"], ["games/packages/" + base.sha256, "base"],
  ]);
  const seen: string[] = [];
  const env = {
    ASSETS: { async fetch(): Promise<Response> { throw Error("not public"); } },
    RELEASES: {
      async get(key: string) {
        seen.push(key);
        const value = objects.get(key);
        return value ? { size: value.length, body: new Response(value).body!, httpEtag: "x", writeHttpMetadata() {} } : null;
      },
      async head(key: string) { return this.get(key); },
    },
  };
  const game = "/games/" + high.id;
  const call = (path: string, headers = {}, method = "GET") => worker.fetch(new Request("https://threert.dev" + path,
    { method, headers: { authorization: "Bearer " + token, ...headers } }), env);
  assert.equal((await call(game, { authorization: "" })).status, 401);
  assert.equal((await call(game, {}, "POST")).status, 405);
  assert.equal((await call("/games/packages/" + high.sha256)).status, 404);
  assert.equal(seen.length, 0);
  assert.deepEqual(await (await call("/games")).json(), [high]);
  const head = await call(game, {}, "HEAD");
  assert.equal(head.status, 200);
  assert.match(head.headers.get("cache-control")!, /no-store/);
  const tag = head.headers.get("etag");
  assert.equal(tag, '"' + high.sha256 + '"');
  assert.equal(await (await call(game)).text(), "high");
  objects.set(deviceKey, JSON.stringify({ ...device, renderers: [{ ...renderer, features: [] }] }));
  seen.length = 0;
  assert.equal((await call(game, { range: "bytes=2-", "if-range": tag })).status, 412);
  assert.equal((await call(game, { "if-match": tag })).status, 412);
  assert.equal(await (await call(game + "?features=meshlet", { "x-features": "meshlet" })).text(), "base");
  objects.set("games/catalog.json", JSON.stringify([high]));
  assert.deepEqual(await (await call("/games")).json(), []);
  assert.equal((await call(game)).status, 404);
  assert.equal((await call(game, {}, "HEAD")).status, 404);
  assert.ok(!seen.includes("games/packages/" + high.sha256));
  objects.set(deviceKey, "{");
  assert.equal((await call(game)).status, 503);
  objects.set(deviceKey, JSON.stringify({ ...device, expiresAt: 1 }));
  assert.equal((await call(game)).status, 403);
  objects.delete(deviceKey);
  assert.equal((await call(game)).status, 403);
});
