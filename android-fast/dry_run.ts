// Fast local Bun dry-run harness to validate all 5 games against our exact runtime!
const realFetch = globalThis.fetch.bind(globalThis);
const realSetInterval = globalThis.setInterval.bind(globalThis);
const realClearInterval = globalThis.clearInterval.bind(globalThis);
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realPerfNow = performance.now.bind(performance);
const realLog = console.log.bind(console);

let drawsSeen = 0, geoms = 0, texs = 0, mats = 0, framesRendered = 0;

(globalThis as any).__native = {
  log: (lvl: number, msg: string) => { if (lvl >= 1 || msg.includes("started") || msg.includes("ERROR")) realLog(`[L${lvl}]`, msg); },
  now: () => realPerfNow(),
  readAsset: () => null,
  fetchStart: (id: number, url: string) => {
    realFetch(url, { headers: { "User-Agent": "curl/8.7.1" } })
      .then(async (r) => {
        const ab = await r.arrayBuffer();
        (globalThis as any).__threertResolveFetch(id, r.status, r.headers.get("content-type") || "", new Uint8Array(ab), "");
      })
      .catch((e) => (globalThis as any).__threertResolveFetch(id, 0, "", new Uint8Array(0), String(e)));
  },
  decodeImageStart: (id: number) => {
    realSetTimeout(() => (globalThis as any).__threertResolveImage(id, 4, 4, new Uint8Array(64).fill(255)), 2);
  },
  uploadGeometry: () => { geoms++; },
  uploadTexture: () => { texs++; },
  upsertMaterial: () => { mats++; },
  renderFrame: (_vp: any, _lt: any, _di: any, _df: any, cnt: number) => {
    if (cnt > 0) { drawsSeen = cnt; framesRendered++; }
    return 1.0;
  },
  clearScene: () => {},
  setResTier: () => {},
  drawHud: () => {},
  renderCanvas2d: (w: number, h: number) => new Uint8Array(Math.min(w, 512) * Math.min(h, 512) * 4),
  gc: () => {},
  getSurfaceSize: () => [1280, 720],
};

await import("./runtime/src/main.ts");
const game = process.argv[2] || "derby";
realLog(`=== DRY-RUN ${game.toUpperCase()} ===`);
(globalThis as any).__threertBoot(game, true, 1280, 720);

let ticks = 0;
const iv = realSetInterval(() => {
  (globalThis as any).__threertTick(realPerfNow());
  ticks++;
  if (ticks % 40 === 0 || (framesRendered === 10)) {
    const doc = (globalThis as any).document;
    const diag = doc.getElementById("diag")?.textContent || "";
    const lt = doc.getElementById("load-text")?.textContent || "";
    const ui = doc.getElementById("ui")?.textContent?.slice(0, 80) || "";
    realLog(`  tick=${ticks} frames3D=${framesRendered} draws=${drawsSeen} geoms=${geoms} texs=${texs} mats=${mats} load="${lt}" diag="${diag.slice(0,180)}" ui="${ui}"`);
  }
  if (framesRendered >= 15 || ticks >= 250) {
    realClearInterval(iv);
    realLog(`RESULT ${game}: ${framesRendered > 0 ? "PASS" : "FAIL"} (frames3D=${framesRendered}, draws=${drawsSeen}, geoms=${geoms}, texs=${texs}, mats=${mats})`);
    process.exit(framesRendered > 0 ? 0 : 1);
  }
}, 16);
