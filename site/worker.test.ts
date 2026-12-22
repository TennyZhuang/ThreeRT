import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { clientFile } from "./worker.ts";
import { releaseArtifacts } from "./tools/releases.ts";

test("Edinburgh comparison and social cards reference the current captures", () => {
  const home = readFileSync(new URL("index.html", import.meta.url), "utf8");
  const guide = readFileSync(new URL("docs/integrate/index.html", import.meta.url), "utf8");
  const asset = (file: string) => {
    const path = "media/edinburgh/" + file;
    const data = readFileSync(new URL(path, import.meta.url));
    return path + "?v=" + createHash("sha256").update(data).digest("hex").slice(0, 12);
  };
  for (const [side, file] of [["a", "web.webp"], ["b", "rt.webp"]] as const) {
    const url = asset(file);
    assert.ok(home.includes(`data-${side}="${url}"`), file);
    assert.ok(guide.includes(`src="../../${url}"`), file);
  }
  const preview = "https://threert.dev/" + asset("card.jpg");
  assert.ok(guide.includes(`property="og:image" content="${preview}"`));
  assert.ok(guide.includes(`name="twitter:image" content="${preview}"`));
});

test("Windows downloads are attachments from R2, with HEAD and resume support", async () => {
  const env = {
    ASSETS: { fetch: async () => new Response("unexpected asset", { status: 500 }) },
    RELEASES: {
      head: async () => ({ size: 100, httpEtag: '"abc"', writeHttpMetadata() {} }),
      get: async (_: string, options: any) => ({
        size: 100, httpEtag: '"abc"', writeHttpMetadata() {},
        range: options.range.has("range") ? { offset: 10, length: 3 } : undefined,
        body: new Blob([new Uint8Array(options.range.has("range") ? 3 : 100)]).stream(),
      }),
    },
  };
  for (const [name, type] of [["ThreeRT-0.4.3-windows-x64-setup.exe", "application/vnd.microsoft.portable-executable"], ["ThreeRT-0.4.3-windows-x64.zip", "application/zip"], ["ThreeRT-0.4.3-windows-x64-SHA256SUMS.txt", "text/plain; charset=utf-8"]]) {
    const url = `https://threert.dev/releases/${name}`;
    const head = await worker.fetch(new Request(url, { method: "HEAD" }), env);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-type"), type);
    assert.equal(head.headers.get("content-disposition"), `attachment; filename="${name}"`);
    assert.equal(head.headers.get("content-length"), "100");
    assert.equal(await head.text(), "");
    const range = await worker.fetch(new Request(url, { headers: { Range: "bytes=10-12" } }), env);
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), "bytes 10-12/100");
    assert.equal((await range.arrayBuffer()).byteLength, 3);
    assert.equal((await worker.fetch(new Request(url, { method: "POST" }), env)).status, 405);
  }
  assert.equal(clientFile("/releases/../secret.exe"), null);
  assert.equal(clientFile("/releases/config.txt"), null);
});

test("the site validates and uploads all three Windows artifacts", () => {
  const windows = { file: "a.exe", portable: { file: "a.zip" }, checksums: { file: "a-SHA256SUMS.txt" } };
  assert.deepEqual(releaseArtifacts({ windows }).filter(a => a.key.startsWith("windows")).map(a => a.entry.file), ["a.exe", "a.zip", "a-SHA256SUMS.txt"]);
});

test("/showcase serves static assets instead of redirecting, while www redirects to apex", async () => {
  const seen: string[] = [];
  const env = {
    ASSETS: {
      fetch: async (req: Request) => {
        seen.push(new URL(req.url).pathname);
        return new Response("ok", { status: 200 });
      },
    },
    RELEASES: {
      head: async () => null,
      get: async () => null,
    },
  };
  for (const path of ["/showcase", "/showcase/", "/showcase/index.html"]) {
    const res = await worker.fetch(new Request(`https://threert.dev${path}`), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("location"), null);
  }
  assert.deepEqual(seen, ["/showcase", "/showcase/", "/showcase/index.html"]);

  const www = await worker.fetch(new Request("https://www.threert.dev/docs/"), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("location"), "https://threert.dev/docs/");
});
