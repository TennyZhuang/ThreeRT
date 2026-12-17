import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { bundleHybridEntry } from "../../hybrid-entry.ts";

const root = join(import.meta.dirname, "../../..");
const bundle = (entry: string) => buildSync({
  entryPoints: [join(root, entry)], bundle: true, format: "iife", globalName: "api",
  platform: "browser", write: false, target: "es2022",
}).outputFiles[0].text;
const runtime = bundle("webgpu/js/index.ts");
const platform = bundle("webgpu/entry/platform.ts");

function guest() {
  const sys: any = { now: () => 0, readAsset() {}, log() {}, wakeAt() {}, requestFrame() {} };
  let creates = 0;
  const gpu = { windowInfo: () => [1600, 1200], windowCanvas: () => 1, canvasResize() {},
    canvasCreate: () => ++creates + 1 };
  const context: any = {
    __boot: { url: "http://localhost/", width: 800, height: 600, dpr: 2 },
    __native: { sys, gpu },
  };
  runInNewContext(runtime, context);
  runInNewContext(platform, context);
  return { g: context, doc: context.document, api: context.api, sys, creates: () => creates };
}

test("canvas-only entries keep native presentation, input and auxiliary contexts without a HUD", async () => {
  const { doc, api, sys, creates } = guest();
  const canvas = doc.createElement("canvas");
  const hits: string[] = [];
  canvas.addEventListener("pointerdown", (e: any) => hits.push(e.target.id));
  canvas.id = "game";
  doc.body.appendChild(canvas);
  assert.equal(api.bindWindow(), canvas);
  assert.equal(canvas.getContext("webgpu").canvas, canvas);
  assert.equal(canvas.getContext("2d"), null);
  assert.equal(creates(), 0);
  canvas.tabIndex = 0;
  canvas.focus();
  assert.equal(sys.hudFlush(0, false), undefined);
  sys.pointer("pointerdown", 20, 35, 0, 1, 0, 0, 0);
  assert.deepEqual(hits, ["game"]);
  const helper = doc.createElement("canvas");
  assert.throws(() => api.bindWindow(helper), /one active/);
  assert.ok(helper.getContext("webgpu"));
  assert.equal(creates(), 1);
  canvas.style.width = "800px";
  await Promise.resolve();
  assert.equal(sys.hudFlush(100, false), undefined);
  api.unbindWindow(canvas);
  assert.throws(() => api.bindWindow(helper), /offscreen context/);
  const next = doc.createElement("canvas");
  assert.equal(api.bindWindow(next), next);
  assert.equal(next.getContext("webgpu").canvas, next);
});

test("an idle page can add controls after the first draw, patch them and resync a recreated view", async () => {
  const { doc, api, sys, g } = guest();
  const canvas = api.bindWindow();
  assert.equal(canvas, doc.querySelector("canvas"));
  assert.equal(canvas.width, 1600);
  assert.equal(sys.hudFlush(0, false), undefined);
  const style = doc.createElement("style");
  style.textContent = ".note { color: red }";
  doc.head.appendChild(style);
  const button = doc.createElement("button");
  button.innerHTML = "<span>first</span>";
  const events: string[] = [];
  button.onclick = (e: any) => events.push(e.target.localName);
  g.addEventListener("click", () => events.push("window"));
  doc.body.appendChild(button);
  await Promise.resolve();
  const first = sys.hudFlush(100, false);
  assert.match(first.body, /first/);
  assert.match(first.head, /color: red/);
  const id = Number(button.getAttribute("data-trt-id"));
  const node = Number(button.firstChild.getAttribute("data-trt-u"));
  sys.hudEvent({ type: "layout", boxes: [[id, 14, 32, 110, 48]] });
  assert.equal(button.offsetWidth, 110);
  assert.equal(doc.elementFromPoint(34, 34), button);
  sys.hudEvent({ type: "pointer", node, event: "click", init: { clientX: 34, clientY: 34 } });
  assert.deepEqual(events, ["span", "window"]);
  await Promise.resolve();
  sys.hudFlush(150, false);
  button.firstChild.textContent = "second";
  await Promise.resolve();
  const patch = sys.hudFlush(200, false);
  assert.equal(patch.body, undefined);
  assert.equal(patch.patches[0].text, "second");
  assert.equal(sys.hudFlush(300, false), undefined);
  const again = sys.hudFlush(400, true);
  assert.match(again.body, /second/);
  assert.match(again.head, /color: red/);
  button.remove();
  sys.hudEvent({ type: "pointer", target: id, event: "click", init: {} });
  assert.deepEqual(events, ["span", "window"]);
  await Promise.resolve();
  assert.equal(sys.hudFlush(500, false).body, "");
});

test("focus reaches native controls once and delayed input cannot activate replacement nodes", async () => {
  const { doc, sys, g } = guest();
  const clicks: string[] = [];
  g.addEventListener("click", (e: any) => clicks.push(e.target.id));
  doc.body.innerHTML = '<input><div id="old">a</div>';
  const input = doc.querySelector("input");
  let changes = 0;
  input.oninput = () => changes++;
  input.focus();
  const first = sys.hudFlush(0, false);
  const id = Number(input.getAttribute("data-trt-id"));
  assert.equal(first.focus, id);
  assert.equal(sys.hudFlush(5, true).focus, id);
  const edits: string[] = [];
  input.addEventListener("compositionend", e => edits.push(e.data));
  input.addEventListener("input", e => edits.push(e.inputType, e.data));
  sys.hudEvent({ type: "composition", event: "compositionend", target: id, data: "中" });
  sys.hudEvent({ type: "form", target: id, value: "中", event: "input", edit: { data: "中", inputType: "insertText" } });
  assert.deepEqual(edits, ["中", "insertText", "中"]);
  changes = 0;
  await Promise.resolve();
  sys.hudFlush(20, false);
  sys.hudEvent({ type: "focus", target: id, focused: true });
  assert.equal(sys.hudFlush(30, false), undefined);
  assert.equal(doc.activeElement, input);
  const node = Number(doc.getElementById("old").getAttribute("data-trt-u"));
  doc.body.innerHTML = '<input><div id="new">b</div>';
  sys.hudEvent({ type: "form", target: id, event: "input", value: "late" });
  await Promise.resolve();
  sys.hudFlush(60, false);
  assert.equal(changes, 0);
  assert.equal(doc.activeElement, doc.body);
  sys.hudEvent({ type: "pointer", node, event: "click", init: {} });
  assert.deepEqual(clicks, []);
  const fresh = Number(doc.getElementById("new").getAttribute("data-trt-u"));
  sys.hudEvent({ type: "pointer", node: fresh, event: "click", init: {} });
  assert.deepEqual(clicks, ["new"]);
});

test("a GUI select preserves text-only options, empty values and equal-valued choices", () => {
  const { doc, sys } = guest();
  doc.body.innerHTML = '<select><option>  New   game </option><option>Other</option>' +
    '<option value="">None</option><option value="">Clear</option></select>';
  const menu = doc.querySelector("select");
  assert.equal(menu.value, "New game");
  menu.value = "Other";
  assert.equal(menu.selectedIndex, 1);
  menu.value = "missing";
  assert.equal(menu.selectedIndex, -1);
  menu.value = "";
  assert.equal(menu.selectedIndex, 2);
  sys.hudFlush(0, false);
  const target = Number(menu.getAttribute("data-trt-id"));
  sys.hudEvent({ type: "form", event: "change", target, value: "", selectedIndex: 3 });
  assert.equal(menu.selectedIndex, 3);
  assert.equal(menu.value, "");
});

test("a rebuilt label cannot reuse a detached badge's desktop event target", async () => {
  const { doc, sys } = guest();
  doc.body.innerHTML = "<div>Finish <span>old</span></div>";
  const label = doc.querySelector("div");
  const clicks: string[] = [];
  label.addEventListener("click", (e: any) => clicks.push(e.target.textContent));
  sys.hudFlush(0, false);
  const key = () => Number(label.lastElementChild.getAttribute("data-trt-u"));
  const old = key();
  label.innerHTML = "Finish <span>new</span>";
  await Promise.resolve();
  assert.match(sys.hudFlush(50, false).body, /new/);
  assert.ok(key() > old);
  for (const node of [old, key()]) sys.hudEvent({ type: "pointer", node, event: "click", init: {} });
  assert.deepEqual(clicks, ["new"]);
});

test("font calibration accompanies the snapshot, retries on reload and never opens a canvas-only view", async () => {
  const { doc, sys } = guest();
  const label = doc.createElement("span");
  label.textContent = "Measured once";
  label.style.fontSize = "18px";
  const width = label.getBoundingClientRect().width;
  assert.ok(width > 0);
  assert.equal(sys.hudFlush(0, false), undefined);
  doc.body.innerHTML = "<section><button>OK</button></section>";
  await Promise.resolve();
  const snapshot = sys.hudFlush(50, false);
  assert.match(snapshot.body, /OK/);
  assert.equal(snapshot.probes.length, 1);
  const again = sys.hudFlush(100, true);
  assert.match(again.body, /OK/);
  assert.deepEqual(again.probes, snapshot.probes);
  const [face, font, sample] = again.probes[0];
  const { approximate } = await import("../../../runtime/dom/text-box.ts");
  let loads = 0;
  doc.fonts.addEventListener("loadingdone", () => loads++);
  sys.hudEvent({ type: "fonts", widths: [[face, approximate(font, sample) * 1.1]] });
  assert.equal(loads, 1);
  assert.ok(label.getBoundingClientRect().width > width);
});

test("the entry packages HTML as data, CSS imports, and project-local image assets", async t => {
  const base = mkdtempSync(join(tmpdir(), "threert-dom-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const out = join(base, "build");
  const assets = join(base, "ui");
  mkdirSync(assets);
  const html = join(base, "a page.html");
  writeFileSync(html, '<div id="app">test</div><script>window.unsafe=true</script>');
  const path = join(base, "main.ts");
  writeFileSync(path, 'import "./ui/style.css"; import { WebGPURenderer } from "three/webgpu"; window.Renderer = WebGPURenderer;');
  writeFileSync(join(assets, "style.css"), ".cover{background:url(./dot.svg)}");
  writeFileSync(join(assets, "dot.svg"), "<svg></svg>");
  const source = await bundleHybridEntry(path, { base, html, assets, out });
  const page = JSON.parse(source.split("\n")[0].slice("Object.assign(__native.sys,".length, -2));
  assert.match(page.html, /^<html>.*id="app"/);
  assert.equal(page.documentURL, "http://localhost/a%20page.html");
  assert.match(page.css, /data:image\/svg\+xml/);
  const [id, mime] = page.files["/ui/dot.svg"];
  assert.equal(mime, "image/svg+xml");
  assert.equal(readFileSync(join(out, "_assets", id), "utf8"), "<svg></svg>");
  await assert.rejects(bundleHybridEntry(path, { base, html: join(root, "README.md") }), /inside the project/);
});
