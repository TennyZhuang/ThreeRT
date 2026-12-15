// ThreeRT Fast Android Runtime Entrypoint.
// Boots the lean DOM + NativeThreeRenderer + ES Module Loader, loads any of the
// 5 pinned Meshy Land games, drives Retroid Pocket Duo controls, and runs active-play benchmarks.

import { GAMES, findGame, type GameSpec } from "./catalog";
import {
  clearTimersAndRaf,
  docBody,
  docObj,
  flushTimersAndRaf,
  getViewport,
  installBrowserGlobals,
  nativeFetch,
  onNativeFetchResolved,
  onNativeImageResolved,
  resetDocumentHtml,
  resolveUrl,
  setBaseUrl,
  setViewport,
  winObj,
} from "./dom";
import { createAppRoot, type AppController } from "./panels/App";
import type { LaunchRequest, QualityMode } from "./panels/dom_bridge";
import { handlePocketSolidTouch, mountSolidPanel } from "./pocket_solid";
import { activeRenderer, invalidateSceneCache, resetRendererCache, setActiveLodProfile, type LodProfile } from "./renderer_shim";

installBrowserGlobals();

let currentGame: GameSpec | null = null;
let autoPlayMode = false;
let gameStartMs = 0;
let lastAutoStepMs = 0;
let autoStepIdx = 0;

// FPS tracker
let fpsFrames = 0;
let fpsWindowStart = 0;
let currentFps = 0;
let smoothFrameMs = 8.0;
let lastTickMs = 0;
let vsyncOriginMs = -1;
let lastRafTs = 0;

let appCtrl: AppController | null = null;
let lastPerfUpdateMs = 0;

function ensureAppMounted() {
  if (appCtrl) return;
  const { Component, ctrl } = createAppRoot(
    (req: LaunchRequest) => {
      autoPlayMode = req.benchmark;
      launchGame(req.game, req.quality, req.resolution, req.benchmark);
    },
    () => returnToMenu(),
  );
  appCtrl = ctrl;
  mountSolidPanel(Component);
}

// Virtual cursor for stick-driven pointer games (Candy, ENT)
let cursorX = 0.5;
let cursorY = 0.5;
const heldKeys = new Set<string>();

// ---------------------------------------------------------------------------
// Generic ES Module Loader + Surgical Three.js Renderer/PostProcessing Hook
// ---------------------------------------------------------------------------
const moduleCache = new Map<string, Promise<Record<string, any>>>();

function patchGameSource(src: string, isEntry: boolean): string {
  let code = src;

  // Replace import.meta.url with runtime module URL
  code = code.replace(/\bimport\.meta\.url\b/g, "__metaUrl");
  code = code.replace(/\bimport\.meta\b/g, "({url:__metaUrl})");

  // 1. Surgical Renderer Hook: intercept WebGLRenderer & WebGPURenderer instantiation!
  if (isEntry) {
    code = code.replace(
      /new\s+[A-Za-z0-9_$]+\(\{([^}]{0,140}antialias:[^}]{0,140})\}\)/g,
      "globalThis.__THREERT_CREATE_RENDERER__({$1})",
    );
    // 2. Surgical PostProcessing / RenderPipeline Hook: bypass Bloom/AO multi-pass!
    code = code.replace(
      "this.isRenderPipeline=!0",
      "return globalThis.__THREERT_CREATE_POST__(arguments[0],arguments[1]);this.isRenderPipeline=!0",
    );
    // 3. Ensure shadowMap stays disabled even if game sets renderer.shadowMap.enabled = true
    code = code.replace(/\.shadowMap\.enabled\s*=\s*(!0|true)/g, ".shadowMap.enabled=false");
    // 4. Skip massive main-thread JS BVH builds & 1.84M-tri hover raycast (e.g. ENT) for locked 60fps
    code = code.replace(
      /\.prototype\.computeBoundsTree=[A-Za-z0-9_$]+,([A-Za-z0-9_$]+)\.prototype\.disposeBoundsTree=[A-Za-z0-9_$]+,([A-Za-z0-9_$]+)\.prototype\.raycast=[A-Za-z0-9_$]+/g,
      ".prototype.computeBoundsTree=function(){},$1.prototype.disposeBoundsTree=function(){},$2.prototype.raycast=function(){}",
    );
    // 5. Skip ENT's WebGPU shader pre-warm loop (deforms 171K flap verts every 40ms for 30s!)
    code = code.replace("for(let e of[S.variant,S.variant===`rnd`?`mrnd`:`rnd`])", "for(let e of[])");
    // 6. Skip Derby's background preload of unplayed arenas during active gameplay (causes 133ms parse spikes)
    code = code.replace("Xk.forEach((e,t)=>Fj(t).catch(()=>{}))", "void 0");
  }

  // Rewrite static ES imports: import{a as b, c}from"./foo.js";
  code = code.replace(
    /\bimport\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']\s*;?/g,
    (_m, spec: string, path: string) => {
      const bindings = spec
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const asM = s.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
          return asM ? `${asM[1]}:${asM[2]}` : s;
        })
        .join(",");
      return `const {${bindings}} = await __import(${JSON.stringify(path)}, __metaUrl);`;
    },
  );
  // Rewrite namespace/default imports if any
  code = code.replace(
    /\bimport\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from\s*["']([^"']+)["']\s*;?/g,
    (_m, id: string, path: string) => `const ${id} = await __import(${JSON.stringify(path)}, __metaUrl);`,
  );
  code = code.replace(
    /\bimport\s+([A-Za-z0-9_$]+)\s+from\s*["']([^"']+)["']\s*;?/g,
    (_m, id: string, path: string) => `const ${id} = (await __import(${JSON.stringify(path)}, __metaUrl)).default;`,
  );

  // Rewrite dynamic import(...) -> __import(..., __metaUrl)
  code = code.replace(/\bimport\s*\(/g, "__import(");

  // Rewrite export{a as b, c}; at module tail
  const exportsList: string[] = [];
  code = code.replace(/\bexport\s*\{([^}]*)\}\s*;?/g, (_m, spec: string) => {
    for (const raw of spec.split(",")) {
      const s = raw.trim();
      if (!s) continue;
      const asM = s.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
      if (asM) exportsList.push(`${JSON.stringify(asM[2])}:${asM[1]}`);
      else exportsList.push(`${JSON.stringify(s)}:${s}`);
    }
    return "";
  });
  code = code.replace(/\bexport\s+default\s+/g, "const __default_export = ");
  if (code.includes("__default_export")) exportsList.push(`"default":__default_export`);

  return `${code}\nreturn {${exportsList.join(",")}};`;
}

async function importModule(specifier: string, referrer: string, isEntry = false): Promise<Record<string, any>> {
  const url = resolveUrl(specifier, referrer);
  const cached = moduleCache.get(url);
  if (cached) return cached;

  const promise = (async () => {
    __native.log(0, `[loader] fetching ${url}`);
    const res = await nativeFetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    const raw = await res.text();
    const transformed = patchGameSource(raw, isEntry);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction("__import", "__metaUrl", transformed);
    const exports = await fn((s: string, r?: string) => importModule(s, r || url, false), url);
    return exports || {};
  })();

  moduleCache.set(url, promise);
  return promise;
}

function scaleLod(base: LodProfile, q: QualityMode): LodProfile {
  const f = q === "detail" ? 1.55 : q === "performance" ? 0.65 : 1.0;
  return {
    staticThresholdTris: Math.round(base.staticThresholdTris * f),
    staticTargetRatio: Math.min(0.95, base.staticTargetRatio * f),
    staticMinTris: Math.round(base.staticMinTris * f),
    staticMaxTris: Math.round(base.staticMaxTris * f),
    instancedThresholdTris: Math.round(base.instancedThresholdTris * f),
    instancedMaxTris: Math.round(base.instancedMaxTris * f),
    skinnedThresholdTris: Math.round(base.skinnedThresholdTris * f),
    skinnedMaxTris: Math.round(base.skinnedMaxTris * f),
    maxInstances: Math.round(base.maxInstances * f),
    maxPoints: Math.round(base.maxPoints * f),
  };
}

// ---------------------------------------------------------------------------
// Launch & Switch Games
// ---------------------------------------------------------------------------
async function launchGame(game: GameSpec, quality: QualityMode = "auto", resHeight?: number, showPerf = false) {
  try {
    ensureAppMounted();
    currentGame = game;
    gameStartMs = __native.now();
    lastAutoStepMs = gameStartMs;
    autoStepIdx = 0;
    fpsFrames = 0;
    fpsWindowStart = gameStartMs;
    currentFps = 0;
    heldKeys.clear();

    clearTimersAndRaf();
    moduleCache.clear();
    resetRendererCache();
    setActiveLodProfile(scaleLod(game.lod, quality));
    __native.setResHeight(resHeight || game.defaultResH);
    __native.gc();

    // Logical DOM & PocketJS coordinate space = 960x540 (exact 16:9 WebView parity!)
    setViewport(960, 540);
    setBaseUrl(game.baseUrl + "index.html");
    appCtrl!.setStatus("");
    appCtrl!.setActiveGame(game.id, showPerf || autoPlayMode);

    // Fetch index.html to populate headless game DOM (inputs/buttons/ids that game JS queries)
    const htmlRes = await nativeFetch(game.baseUrl + "index.html");
    const html = await htmlRes.text();
    resetDocumentHtml(html);

    // Load & execute the game entry ES module!
    const entryUrl = game.baseUrl + game.entry;
    await importModule(entryUrl, game.baseUrl + "index.html", true);

    // Fire DOMContentLoaded & load & resize events so game sizes itself
    docObj.dispatchEvent({ type: "DOMContentLoaded" });
    winObj.dispatchEvent({ type: "load" });
    winObj.dispatchEvent({ type: "resize" });

    __native.log(0, `[loader] ${game.id} started!`);
  } catch (e: any) {
    __native.log(2, `[launchGame:${game.id}] ${e?.stack || e}`);
    returnToMenu(`Error loading ${game.shortTitle}: ${e?.message || e}`);
  }
}

function returnToMenu(msg = "") {
  currentGame = null;
  autoPlayMode = false;
  clearTimersAndRaf();
  moduleCache.clear();
  resetRendererCache();
  __native.gc();
  ensureAppMounted();
  appCtrl!.setActiveGame(null, false);
  appCtrl!.setStatus(msg);
}

// ---------------------------------------------------------------------------
// Input Dispatch (Gamepad + Touch -> Keyboard/Pointer/Click)
// ---------------------------------------------------------------------------
function sendKey(code: string, down: boolean) {
  if (!code) return;
  if (down && heldKeys.has(code)) return;
  if (!down && !heldKeys.has(code)) return;
  if (down) heldKeys.add(code);
  else heldKeys.delete(code);

  const key = code.startsWith("Key") ? code.slice(3).toLowerCase() : code === "Space" ? " " : code;
  const ev = new (globalThis as any).KeyboardEvent(down ? "keydown" : "keyup", { key, code, bubbles: true });
  winObj.dispatchEvent(ev);
  docObj.dispatchEvent(ev);
}

function sendPointer(type: string, nx: number, ny: number, button = 0, buttons = 0, mx = 0, my = 0) {
  const [vw, vh] = getViewport();
  const clientX = nx * vw;
  const clientY = ny * vh;
  const ev = new (globalThis as any).PointerEvent(type, { clientX, clientY, button, buttons, movementX: mx, movementY: my, bubbles: true });
  const target = activeRenderer?.domElement || docObj.body;
  // Dispatch to canvas first; only forward move/up to document/window (never duplicate pointerdown on OrbitControls!)
  target.dispatchEvent(ev);
  if (type !== "pointerdown" && type !== "mousedown") {
    docObj.dispatchEvent(ev);
    winObj.dispatchEvent(ev);
  }
}

function clickPrimaryDomButton(): boolean {
  const preferred = /start|play|race|continue|next|ride|begin|solo|go|开始|继续/i;
  const btns = docBody.querySelectorAll("button").filter((b) => !b.hidden && !b.disabled && b.style?.display !== "none");
  for (const b of btns) {
    if (preferred.test(b.textContent)) { b.click(); return true; }
  }
  if (btns.length > 0) { btns[0].click(); return true; }
  return false;
}

function handleInput(ev: any) {
  if (ev.t === "touch") {
    // Route touch through native PocketJS Solid JSX hit-testing first!
    if (handlePocketSolidTouch(ev)) {
      invalidateSceneCache();
      return;
    }
    if (!currentGame) return;
    cursorX = ev.x;
    cursorY = ev.y;
    const mapType = ev.a === "down" ? "pointerdown" : ev.a === "move" ? "pointermove" : "pointerup";
    sendPointer(mapType, ev.x, ev.y, 0, ev.a === "up" ? 0 : 1);
    if (ev.a === "down") sendPointer("mousedown", ev.x, ev.y, 0, 1);
    if (ev.a === "move") sendPointer("mousemove", ev.x, ev.y, 0, 1);
    if (ev.a === "up") sendPointer("mouseup", ev.x, ev.y, 0, 0);
    return;
  }

  if (!currentGame) {
    appCtrl?.handleLauncherInput(ev);
    return;
  }

  if (ev.t === "pad") {
    const down = ev.a === "down";
    if (down && ev.b === "select") { returnToMenu(); return; }
    if (down) invalidateSceneCache();
    const mapped = currentGame.controls[ev.b];
    if (mapped === "Mouse0") {
      sendPointer(down ? "pointerdown" : "pointerup", cursorX, cursorY, 0, down ? 1 : 0);
      sendPointer(down ? "mousedown" : "mouseup", cursorX, cursorY, 0, down ? 1 : 0);
    } else if (mapped === "Continue" || mapped === "Shape") {
      if (down) clickPrimaryDomButton();
    } else if (mapped) {
      if (down && (ev.b === "a" || ev.b === "start")) clickPrimaryDomButton();
      sendKey(mapped, down);
    }
    return;
  }

  if (ev.t === "axes") {
    sendKey("KeyA", ev.lx < -0.35 || ev.hx < -0.5);
    sendKey("KeyD", ev.lx > 0.35 || ev.hx > 0.5);
    sendKey("KeyW", ev.ly < -0.35 || ev.hy < -0.5 || ev.rt > 0.3);
    sendKey("KeyS", ev.ly > 0.35 || ev.hy > 0.5 || ev.lt > 0.3);
    if (Math.abs(ev.rx) > 0.15 || Math.abs(ev.ry) > 0.15) {
      cursorX = Math.max(0.05, Math.min(0.95, cursorX + ev.rx * 0.02));
      cursorY = Math.max(0.05, Math.min(0.95, cursorY + ev.ry * 0.02));
      sendPointer("pointermove", cursorX, cursorY, 0, 0, ev.rx * 12, ev.ry * 12);
    }
  }
}

// ---------------------------------------------------------------------------
// Auto-Play Active Gameplay Driver (for reproducible 60fps benchmarks!)
// ---------------------------------------------------------------------------
function tickAutoPlay(nowMs: number) {
  if (!autoPlayMode || !currentGame) return;
  const elapsed = nowMs - gameStartMs;
  if (elapsed < 1800) return;

  // Periodically click start/play buttons & send active game inputs!
  if (nowMs - lastAutoStepMs > 1200) {
    lastAutoStepMs = nowMs;
    autoStepIdx++;
    const id = currentGame.id;

    // Click primary DOM buttons (e.g. Derby #play / #start, Snowball Start, Candy shape/continue, ENT play, Bull ride)
    if (id === "derby") {
      // Reliably click #play on title screen and #start on garage screen whenever visible!
      const titleSec = docObj.getElementById("title");
      const garageSec = docObj.getElementById("garage");
      if (titleSec && !titleSec.classList.contains("hidden")) {
        docObj.getElementById("play")?.click();
      } else if (garageSec && !garageSec.classList.contains("hidden")) {
        docObj.getElementById("start")?.click();
      }
    } else if (autoStepIdx <= 4) {
      const specialIds = ["play", "start", "btn-start", "start-btn"];
      let clicked = false;
      for (const sid of specialIds) {
        const el = docObj.getElementById(sid);
        if (el) { el.click(); clicked = true; }
      }
      if (!clicked) clickPrimaryDomButton();
      sendKey("Space", true);
      setTimeout(() => sendKey("Space", false), 120);
    }

    if (id === "derby") {
      sendKey("KeyW", true);
      sendKey("KeyA", (autoStepIdx % 4) === 0);
      sendKey("KeyD", (autoStepIdx % 4) === 2);
      if (autoStepIdx % 3 === 0) { sendKey("Space", true); setTimeout(() => sendKey("Space", false), 200); }
    } else if (id === "snowball") {
      sendKey("KeyW", (autoStepIdx % 2) === 0);
      sendKey("KeyD", (autoStepIdx % 3) === 0);
      sendKey("KeyJ", true);
      setTimeout(() => sendKey("KeyJ", false), 350);
    } else if (id === "candy") {
      // Smooth drag gesture on candy pot/mold
      const x0 = 0.5, y0 = 0.35 + (autoStepIdx % 3) * 0.1;
      sendPointer("pointerdown", x0, y0, 0, 1);
      setTimeout(() => sendPointer("pointermove", x0 + 0.08, y0 + 0.18, 0, 1), 120);
      setTimeout(() => sendPointer("pointerup", x0 + 0.08, y0 + 0.18, 0, 0), 260);
    } else if (id === "ent") {
      // Gently orbit camera horizontally around the anatomy (stays framed cleanly above the table)
      sendPointer("pointerdown", 0.5, 0.5, 0, 1);
      setTimeout(() => sendPointer("pointermove", 0.55, 0.5, 0, 1, 16, 0), 100);
      setTimeout(() => sendPointer("pointerup", 0.55, 0.5, 0, 0), 220);
    } else if (id === "bull") {
      // Open gate cleanly once, then balance steer smoothly without spamming resets
      if (autoStepIdx % 5 === 1) {
        sendKey("Space", true);
        setTimeout(() => sendKey("Space", false), 100);
      }
      sendKey("KeyA", (autoStepIdx % 2) === 0);
      sendKey("KeyD", (autoStepIdx % 2) === 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Native Entry Hooks called from Rust lib.rs
// ---------------------------------------------------------------------------
const g: any = globalThis;

g.__threertBoot = (initialGame: string, autoPlay: boolean, w: number, h: number) => {
  __native.log(0, `[boot] game=${initialGame} wasm=${typeof (globalThis as any).WebAssembly} size=${w}x${h}`);
  setViewport(960, 540);
  // Log any silent game #diag or #load-text error messages
  setInterval(() => {
    const diag = docObj?.getElementById("diag")?.textContent;
    if (diag && diag !== (g as any)._lastDiag) {
      (g as any)._lastDiag = diag;
      __native.log(2, `[game #diag] ${diag.slice(0, 400)}`);
    }
    const lt = docObj?.getElementById("load-text")?.textContent;
    if (lt && lt !== (g as any)._lastLt) {
      (g as any)._lastLt = lt;
      __native.log(0, `[game #load-text] ${lt}`);
    }
  }, 1500);
  autoPlayMode = !!autoPlay;
  ensureAppMounted();
  const spec = initialGame ? findGame(initialGame) : null;
  if (spec) {
    launchGame(spec, "auto", spec.defaultResH, autoPlayMode);
  } else {
    appCtrl!.setActiveGame(null, false);
  }
};

g.__threertResize = (_w: number, _h: number) => {
  setViewport(960, 540);
  winObj.dispatchEvent({ type: "resize" });
};

const emptyF16 = new Float32Array(16);
const emptyF28 = new Float32Array(28);
const emptyI0 = new Int32Array(0);
const emptyF0 = new Float32Array(0);

g.__threertTick = (vsyncMs: number) => {
  const t0 = __native.now();
  lastTickMs = t0;
  // Pass smooth hardware VSync timestamp (exact 16.667ms steps!) to rAF so game frame-rate
  // estimators (ENT's H$, Derby's WM/qM) never mis-detect 120Hz or skip frames on thread jitter!
  if (vsyncOriginMs < 0) vsyncOriginMs = vsyncMs - t0;
  let rafTs = vsyncMs - vsyncOriginMs;
  if (rafTs <= lastRafTs + 1.0) rafTs = lastRafTs + 16.6667;
  lastRafTs = rafTs;
  fpsFrames++;
  if (t0 - fpsWindowStart >= 1000) {
    currentFps = (fpsFrames * 1000) / Math.max(t0 - fpsWindowStart, 1);
    fpsFrames = 0;
    fpsWindowStart = t0;
  }

  tickAutoPlay(t0);
  flushTimersAndRaf(rafTs);

  __pocket.tick();

  if (!currentGame) {
    // PocketJS Solid JSX Launcher presents cleanly at 60Hz
    __native.renderFrame(emptyF16, emptyF28, emptyI0, emptyF0, 0, emptyF0, emptyF0);
  } else {
    const workMs = __native.now() - t0;
    smoothFrameMs = smoothFrameMs * 0.85 + workMs * 0.15;
    if (t0 - lastPerfUpdateMs > 1000) {
      lastPerfUpdateMs = t0;
      const fpsStr = currentFps > 1 ? `${currentFps.toFixed(1)} fps · ${smoothFrameMs.toFixed(1)} ms` : "Loading...";
      appCtrl?.setPerfText(fpsStr);
    }
    // If game hasn't rendered a 3D frame yet (loading screen), still present PocketJS loading UI!
    if (!activeRenderer || activeRenderer.info.render.frame === 0) {
      __native.renderFrame(emptyF16, emptyF28, emptyI0, emptyF0, 0, emptyF0, emptyF0);
    }
  }
};

g.__threertResolveFetch = onNativeFetchResolved;
g.__threertResolveImage = onNativeImageResolved;
g.__threertInput = (json: string) => {
  try {
    handleInput(JSON.parse(json));
  } catch (e) {
    __native.log(2, `input parse err: ${e}`);
  }
};
