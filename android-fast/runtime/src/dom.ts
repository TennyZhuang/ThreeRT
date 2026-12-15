// Lean browser/DOM/Fetch/Image/Canvas2D/Audio/Timer runtime for JSC on Android.
// Zero WebView: visible DOM buttons, text, and HUD readouts are projected straight
// to the native GLES3 single-pass HUD bitmap at <= 10 Hz only when mutated.

export interface NativeBridge {
  log(level: number, msg: string): void;
  now(): number;
  readAsset(path: string): Uint8Array | null;
  fetchStart(reqId: number, url: string): void;
  decodeImageStart(reqId: number, bytes: Uint8Array, maxDim: number): void;
  uploadGeometry(
    id: number,
    pos: Float32Array,
    norm: Float32Array | null,
    uv: Float32Array | null,
    col: Float32Array | null,
    colItemSize: number,
    skinIdx: Float32Array | null,
    skinWt: Float32Array | null,
    idx: Uint32Array | null,
    modeCode: number,
    targetTris: number,
  ): void;
  uploadTexture(id: number, w: number, h: number, rgba: Uint8Array, repeatS: boolean, repeatT: boolean): void;
  upsertMaterial(id: number, floats: Float32Array, ints: Int32Array): void;
  renderFrame(
    viewProj: Float32Array,
    lighting: Float32Array,
    drawInts: Int32Array,
    drawFloats: Float32Array,
    drawCount: number,
    instData: Float32Array,
    boneData: Float32Array,
  ): number;
  clearScene(): void;
  setResTier(tier: number): void;
  setResHeight(height: number): void;
  drawHud(jsonCmds: string): void;
  renderCanvas2d(w: number, h: number, jsonOps: string): Uint8Array | null;
  gc(): void;
  getSurfaceSize(): [number, number];
}

export interface PocketBridge {
  createNode(type: number): number;
  destroyNode(id: number): void;
  insertBefore(parent: number, child: number, anchor: number): void;
  removeChild(parent: number, child: number): void;
  setProp(id: number, prop: number, value: number): void;
  setPropsBatch(id: number, props: Int32Array, vals: Float32Array): void;
  setText(id: number, text: string): void;
  measureText(text: string, slot: number): number;
  uploadImgEntry(bytes: Uint8Array): number;
  uploadRgba(w: number, h: number, rgba: Uint8Array, linear: boolean): number;
  freeTexture(handle: number): void;
  setImage(id: number, handle: number): void;
  hitTest(x: number, y: number): number;
  layoutOf(id: number): [number, number, number, number];
  setViewport(w: number, h: number): void;
  reset(): void;
  loadStyles(bytes: Uint8Array): boolean;
  setStyle(id: number, styleId: number): void;
  setFocus(id: number): void;
  setActive(id: number, active: boolean): void;
  tick(): void;
}

declare global {
  var __native: NativeBridge;
  var __pocket: PocketBridge;
}

// ---------------------------------------------------------------------------
// Console + Performance + Timers + RAF
// ---------------------------------------------------------------------------
let baseUrl = "https://localhost/";
let viewW = 1280;
let viewH = 720;

export function setBaseUrl(url: string) {
  baseUrl = url;
  (globalThis as any).location.href = url;
  try {
    const u = new MiniURL(url);
    (globalThis as any).location.origin = u.origin;
    (globalThis as any).location.pathname = u.pathname;
    (globalThis as any).location.protocol = u.protocol;
    (globalThis as any).location.host = u.host;
    (globalThis as any).location.hostname = u.hostname;
  } catch {}
}

export function getViewport(): [number, number] {
  return [viewW, viewH];
}

export function setViewport(w: number, h: number) {
  viewW = Math.max(320, w | 0);
  viewH = Math.max(180, h | 0);
  (globalThis as any).innerWidth = viewW;
  (globalThis as any).innerHeight = viewH;
  if (docRoot) {
    docRoot.clientWidth = viewW;
    docRoot.clientHeight = viewH;
  }
}

let rafSeq = 1;
const rafMap = new Map<number, (ts: number) => void>();

interface TimerEntry {
  id: number;
  cb: (...args: any[]) => void;
  args: any[];
  fireAt: number;
  interval: number;
}
let timerSeq = 1;
const timers = new Map<number, TimerEntry>();
const microtasks: Array<() => void> = [];

export function flushTimersAndRaf(nowMs: number) {
  // Microtasks first
  while (microtasks.length > 0) {
    const fn = microtasks.shift()!;
    try { fn(); } catch (e) { logErr("microtask", e); }
  }
  // Due timers
  if (timers.size > 0) {
    const due: TimerEntry[] = [];
    for (const t of timers.values()) {
      if (t.fireAt <= nowMs) due.push(t);
    }
    for (const t of due) {
      if (!timers.has(t.id)) continue;
      if (t.interval > 0) {
        t.fireAt = nowMs + t.interval;
      } else {
        timers.delete(t.id);
      }
      try { t.cb(...t.args); } catch (e) { logErr("timer", e); }
    }
  }
  // RAF callbacks (snapshot current queue)
  if (rafMap.size > 0) {
    const batch = Array.from(rafMap.entries());
    rafMap.clear();
    for (const [, cb] of batch) {
      try { cb(nowMs); } catch (e) { logErr("raf", e); }
    }
  }
}

export function clearTimersAndRaf() {
  rafMap.clear();
  timers.clear();
  microtasks.length = 0;
}

function logErr(tag: string, e: any) {
  const s = e && e.stack ? `${e.message || e}\n${e.stack}` : String(e);
  __native.log(2, `[${tag}] ${s}`);
}

// ---------------------------------------------------------------------------
// URL + URLSearchParams + TextDecoder/TextEncoder + Base64
// ---------------------------------------------------------------------------
class MiniURL {
  href: string;
  protocol = "https:";
  host = "";
  hostname = "";
  port = "";
  origin = "";
  pathname = "/";
  search = "";
  hash = "";
  searchParams: MiniURLSearchParams;

  constructor(input: string | MiniURL, base?: string | MiniURL) {
    const raw = String(input);
    const b = base !== undefined ? String(base) : "";
    this.href = resolveUrl(raw, b);
    const m = this.href.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
    if (m) {
      this.protocol = m[1];
      this.host = m[2] || "";
      const hp = this.host.split(":");
      this.hostname = hp[0] || "";
      this.port = hp[1] || "";
      this.origin = `${this.protocol}//${this.host}`;
      this.pathname = m[3] || "/";
      this.search = m[4] || "";
      this.hash = m[5] || "";
    }
    this.searchParams = new MiniURLSearchParams(this.search);
  }
  toString() { return this.href; }

  static blobMap = new Map<string, Uint8Array>();
  static blobSeq = 1;
  static createObjectURL(blob: any): string {
    const id = `blob:threert/${MiniURL.blobSeq++}`;
    if (blob && blob._bytes instanceof Uint8Array) {
      MiniURL.blobMap.set(id, blob._bytes);
    }
    return id;
  }
  static revokeObjectURL(url: string) {
    MiniURL.blobMap.delete(url);
  }
}

class MiniURLSearchParams {
  private map = new Map<string, string[]>();
  constructor(init?: string) {
    if (typeof init === "string") {
      const s = init.startsWith("?") ? init.slice(1) : init;
      for (const part of s.split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        const k = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);
        const v = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : "");
        const arr = this.map.get(k) || [];
        arr.push(v);
        this.map.set(k, arr);
      }
    }
  }
  get(k: string) { return this.map.get(k)?.[0] ?? null; }
  has(k: string) { return this.map.has(k); }
  set(k: string, v: string) { this.map.set(k, [String(v)]); }
  toString() {
    const out: string[] = [];
    for (const [k, vs] of this.map) {
      for (const v of vs) out.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
    return out.join("&");
  }
}

export function resolveUrl(input: string, base?: string): string {
  if (!input) return base || baseUrl;
  if (/^(https?:|blob:|data:)/i.test(input)) return input;
  const b = base || baseUrl;
  const m = b.match(/^([a-zA-Z]+:\/\/[^/?#]*)([^?#]*)/);
  if (!m) return input;
  const origin = m[1];
  let path = m[2] || "/";
  if (input.startsWith("//")) return "https:" + input;
  if (input.startsWith("/")) return origin + normalizePath(input);
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "/";
  const qIdx = input.search(/[?#]/);
  const relPath = qIdx >= 0 ? input.slice(0, qIdx) : input;
  const tail = qIdx >= 0 ? input.slice(qIdx) : "";
  return origin + normalizePath(dir + relPath) + tail;
}

function normalizePath(p: string): string {
  const parts = p.split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "/" + out.join("/");
}

function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if (b0 < 0xe0 && i < n) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if (b0 < 0xf0 && i + 1 < n) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    } else if (i + 2 < n) {
      const cp = (((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function utf8Encode(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const c2 = str.charCodeAt(++i);
      const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return new Uint8Array(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeBase64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/=]/g, "");
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((clean.length * 3) / 4 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = B64.indexOf(clean[i + 1]);
    const c = B64.indexOf(clean[i + 2]);
    const d = B64.indexOf(clean[i + 3]);
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0 && p < out.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0 && p < out.length) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

function decodeDataUrl(url: string): { mime: string; bytes: Uint8Array } {
  const comma = url.indexOf(",");
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  const isB64 = meta.includes(";base64");
  const mime = meta.split(";")[0] || "application/octet-stream";
  const bytes = isB64 ? decodeBase64(body) : utf8Encode(decodeURIComponent(body));
  return { mime, bytes };
}

class MiniBlob {
  _bytes: Uint8Array;
  type: string;
  size: number;
  constructor(parts: any[] = [], opts: any = {}) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (const p of parts) {
      let u8: Uint8Array;
      if (p instanceof Uint8Array) u8 = p;
      else if (ArrayBuffer.isView(p)) u8 = new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
      else if (p instanceof ArrayBuffer) u8 = new Uint8Array(p);
      else if (p instanceof MiniBlob) u8 = p._bytes;
      else u8 = utf8Encode(String(p));
      chunks.push(u8);
      total += u8.length;
    }
    this._bytes = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      this._bytes.set(c, off);
      off += c.length;
    }
    this.size = total;
    this.type = opts.type || "";
  }
  async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength); }
  async text() { return utf8Decode(this._bytes); }
}

// ---------------------------------------------------------------------------
// Async Native Fetch + Image Decode Bridges
// ---------------------------------------------------------------------------
let fetchSeq = 1;
const pendingFetches = new Map<number, { resolve: (r: any) => void; reject: (e: any) => void; url: string }>();

let imgSeq = 1;
const pendingImages = new Map<number, (res: { w: number; h: number; rgba: Uint8Array }) => void>();

export function onNativeFetchResolved(reqId: number, status: number, ct: string, body: Uint8Array, err: string) {
  const entry = pendingFetches.get(reqId);
  if (!entry) return;
  pendingFetches.delete(reqId);
  if (status <= 0 && err) {
    __native.log(2, `[fetch FAIL] ${entry.url}: ${err}`);
    entry.reject(new Error(`fetch ${entry.url}: ${err}`));
    return;
  }
  if (status !== 200 || body.length > 500000) {
    __native.log(0, `[fetch] ${status} ${(body.length / 1024) | 0}KB ${entry.url.slice(-48)}`);
  }
  entry.resolve(makeResponse(entry.url, status, ct, body));
}

export function onNativeImageResolved(reqId: number, w: number, h: number, rgba: Uint8Array) {
  const cb = pendingImages.get(reqId);
  if (!cb) return;
  pendingImages.delete(reqId);
  if (w <= 0 || h <= 0) __native.log(2, `[decodeImage FAIL] reqId=${reqId} w=${w} h=${h}`);
  cb({ w, h, rgba });
}

function makeResponse(url: string, status: number, ct: string, bytes: Uint8Array) {
  const headersMap = new Map<string, string>([
    ["content-type", ct || "application/octet-stream"],
    ["content-length", String(bytes.length)],
  ]);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : String(status),
    url,
    headers: {
      get: (k: string) => headersMap.get(k.toLowerCase()) ?? null,
      has: (k: string) => headersMap.has(k.toLowerCase()),
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async text() {
      return utf8Decode(bytes);
    },
    async json() {
      return JSON.parse(utf8Decode(bytes));
    },
    async blob() {
      return new MiniBlob([bytes], { type: ct });
    },
    clone() {
      return makeResponse(url, status, ct, bytes);
    },
  };
}

export function nativeFetch(input: any, _init?: any): Promise<any> {
  const raw = typeof input === "string" ? input : input?.url || String(input);
  const url = resolveUrl(raw);
  // Short-circuit Meshy dev-server endpoints that do not exist in standalone mobile runtime
  if (url.includes("/__meshy/")) {
    return Promise.resolve(makeResponse(url, 404, "application/json", utf8Encode("{}")));
  }
  if (url.startsWith("blob:")) {
    const b = MiniURL.blobMap.get(url);
    if (!b) return Promise.reject(new Error(`blob not found: ${url}`));
    return Promise.resolve(makeResponse(url, 200, "application/octet-stream", b));
  }
  if (url.startsWith("data:")) {
    const { mime, bytes } = decodeDataUrl(url);
    return Promise.resolve(makeResponse(url, 200, mime, bytes));
  }
  return new Promise((resolve, reject) => {
    const id = fetchSeq++;
    pendingFetches.set(id, { resolve, reject, url });
    __native.fetchStart(id, url);
  });
}

export function decodeImageBytes(bytes: Uint8Array, maxDim = 512): Promise<{ w: number; h: number; rgba: Uint8Array }> {
  return new Promise((resolve) => {
    const id = imgSeq++;
    pendingImages.set(id, resolve);
    __native.decodeImageStart(id, bytes, maxDim);
  });
}

// ---------------------------------------------------------------------------
// Minimal DOM + EventTarget + Canvas2D + Image + AudioContext
// ---------------------------------------------------------------------------
export class MiniEventTarget {
  _listeners = new Map<string, Set<Function>>();
  addEventListener(type: string, fn: any) {
    if (!fn) return;
    let set = this._listeners.get(type);
    if (!set) { set = new Set(); this._listeners.set(type, set); }
    set.add(fn);
  }
  removeEventListener(type: string, fn: any) {
    this._listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: any): boolean {
    if (!ev || !ev.type) return true;
    if (!ev.target) ev.target = this;
    ev.currentTarget = this;
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
    const set = this._listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) {
        try { fn.call(this, ev); } catch (e) { logErr(`event:${ev.type}`, e); }
      }
    }
    const handler = (this as any)[`on${ev.type}`];
    if (typeof handler === "function") {
      try { handler.call(this, ev); } catch (e) { logErr(`on${ev.type}`, e); }
    }
    return !ev.defaultPrevented;
  }
}

export let domVersion = 1;
export let structureVersion = 1;
export let styleVersion = 1;
export function markDomDirty() { domVersion++; structureVersion++; }
export function markTextDirty() { domVersion++; }
export function markStyleDirty() { styleVersion++; domVersion++; structureVersion++; }

class MiniClassList {
  private set = new Set<string>();
  constructor(private el: MiniElement) {}
  _setFromString(s: string) {
    const next = new Set<string>();
    for (const c of s.trim().split(/\s+/)) if (c) next.add(c);
    if (next.size === this.set.size) {
      let same = true;
      for (const c of next) if (!this.set.has(c)) { same = false; break; }
      if (same) return;
    }
    this.set = next;
    markDomDirty();
  }
  add(...cs: string[]) {
    let changed = false;
    for (const c of cs) if (c && !this.set.has(c)) { this.set.add(c); changed = true; }
    if (changed) markDomDirty();
  }
  remove(...cs: string[]) {
    let changed = false;
    for (const c of cs) if (this.set.delete(c)) changed = true;
    if (changed) markDomDirty();
  }
  toggle(c: string, force?: boolean) {
    const had = this.set.has(c);
    const on = force !== undefined ? !!force : !had;
    if (on === had) return on;
    if (on) this.set.add(c); else this.set.delete(c);
    markDomDirty();
    return on;
  }
  contains(c: string) { return this.set.has(c); }
  toString() { return Array.from(this.set).join(" "); }
}

const IGNORED_STYLE_KEYS = new Set([
  "cursor", "touch-action", "user-select", "-webkit-user-select", "will-change",
  "transition", "animation", "outline", "resize", "caret-color",
]);
function toKebab(p: string): string {
  return p.startsWith("--") ? p : p.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

class MiniStyle {
  private props: Record<string, string> = {};
  _map = new Map<string, string>();
  constructor() {
    return new Proxy(this, {
      get: (target, prop: string) => {
        if (prop in target) return (target as any)[prop];
        return target.props[prop] ?? "";
      },
      set: (target, prop: string, val: any) => {
        if (prop === "cssText") {
          target.props = {};
          target._map.clear();
          for (const rule of String(val || "").split(";")) {
            const idx = rule.indexOf(":");
            if (idx > 0) {
              const rawK = rule.slice(0, idx).trim();
              const v = rule.slice(idx + 1).trim();
              const kk = toKebab(rawK);
              const cc = rawK.startsWith("--") ? rawK : rawK.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
              target.props[cc] = v;
              if (v) target._map.set(kk, v);
            }
          }
          markDomDirty();
          return true;
        }
        const sv = val == null ? "" : String(val);
        if (target.props[prop] !== sv) {
          target.props[prop] = sv;
          const kk = toKebab(prop);
          if (sv) target._map.set(kk, sv);
          else target._map.delete(kk);
          if (!IGNORED_STYLE_KEYS.has(kk)) markDomDirty();
        }
        return true;
      },
    });
  }
  setProperty(k: string, v: string) {
    const sv = v == null ? "" : String(v);
    const kk = toKebab(k);
    const cc = k.startsWith("--") ? k : k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (this.props[cc] === sv && this._map.get(kk) === sv) return;
    this.props[cc] = sv;
    if (sv) this._map.set(kk, sv);
    else this._map.delete(kk);
    if (!IGNORED_STYLE_KEYS.has(kk)) markDomDirty();
  }
  removeProperty(k: string) {
    const kk = toKebab(k);
    const cc = k.startsWith("--") ? k : k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!(cc in this.props) && !this._map.has(kk)) return "";
    const old = this.props[cc] ?? "";
    delete this.props[cc];
    this._map.delete(kk);
    if (!IGNORED_STYLE_KEYS.has(kk)) markDomDirty();
    return old;
  }
  getPropertyValue(k: string) {
    return this._map.get(toKebab(k)) ?? "";
  }
}

export class MiniElement extends MiniEventTarget {
  tagName: string;
  nodeName: string;
  nodeType = 1;
  id = "";
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  parentElement: MiniElement | null = null;
  style: any = new MiniStyle();
  classList: MiniClassList;
  dataset: Record<string, string> = {};
  attributesMap = new Map<string, string>();
  hidden = false;
  disabled = false;
  checked = false;
  value = "";
  type = "";
  min = "";
  max = "";
  step = "";
  placeholder = "";
  selectedIndex = 0;
  tabIndex = 0;
  _layoutRect: [number, number, number, number] | null = null;
  _pocketId = 0;
  _svgMarkup = "";
  _scrollY = 0;
  _scrollH = 0;
  _is3dSurface = false;
  _clientW = 960;
  _clientH = 540;
  offsetLeft = 0;
  offsetTop = 0;
  scrollLeft = 0;
  _text = "";

  get clientWidth() { return this._layoutRect ? Math.round(this._layoutRect[2]) : this._clientW; }
  set clientWidth(v: number) { this._clientW = v; }
  get clientHeight() { return this._layoutRect ? Math.round(this._layoutRect[3]) : this._clientH; }
  set clientHeight(v: number) { this._clientH = v; }
  get offsetWidth() { return this._layoutRect ? Math.round(this._layoutRect[2]) : this._clientW; }
  get offsetHeight() { return this._layoutRect ? Math.round(this._layoutRect[3]) : this._clientH; }
  get scrollWidth() { return this.clientWidth; }
  get scrollHeight() { return Math.max(this.clientHeight, this._scrollH); }
  get scrollTop() { return this._scrollY; }
  set scrollTop(v: number) { this._scrollY = Math.max(0, Number(v) || 0); markDomDirty(); }

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.classList = new MiniClassList(this);
  }

  get className() { return this.classList.toString(); }
  set className(v: string) { this.classList._setFromString(String(v || "")); }
  get ownerDocument() { return docObj; }
  shadowRoot: MiniElement | null = null;
  attachShadow(_init?: any) {
    if (!this.shadowRoot) {
      this.shadowRoot = new MiniElement("#SHADOW");
      this.shadowRoot.parentNode = this;
      this.shadowRoot.parentElement = this;
    }
    return this.shadowRoot;
  }
  getElementById(id: string) { return this.querySelector("#" + id); }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    let s = this._text;
    for (const c of this.children) s += c.textContent;
    return s;
  }
  set textContent(v: string) {
    const s = v == null ? "" : String(v);
    if (this._text !== s || this.children.length > 0) {
      const hadKids = this.children.length > 0;
      this._text = s;
      this.children.length = 0;
      if (this.tagName === "STYLE") markStyleDirty();
      else if (hadKids) markDomDirty();
      else markTextDirty();
    }
  }
  get innerText() { return this.textContent; }
  set innerText(v: string) { this.textContent = v; }

  get innerHTML() { return this._text; }
  set innerHTML(html: string) {
    this.children.length = 0;
    this._text = "";
    parseHtmlInto(this, String(html || ""));
    markDomDirty();
  }

  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children[this.children.length - 1] ?? null; }
  get firstElementChild() {
    for (let i = 0; i < this.children.length; i++) {
      if (this.children[i].tagName !== "#TEXT") return this.children[i];
    }
    return null;
  }
  get lastElementChild() {
    for (let i = this.children.length - 1; i >= 0; i--) {
      if (this.children[i].tagName !== "#TEXT") return this.children[i];
    }
    return null;
  }
  get childElementCount() {
    let n = 0;
    for (let i = 0; i < this.children.length; i++) if (this.children[i].tagName !== "#TEXT") n++;
    return n;
  }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null;
  }
  get previousSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return i > 0 ? p.children[i - 1] : null;
  }
  get nextElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    if (i < 0) return null;
    for (let j = i + 1; j < p.children.length; j++) {
      if (p.children[j].tagName !== "#TEXT") return p.children[j];
    }
    return null;
  }
  get previousElementSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    for (let j = i - 1; j >= 0; j--) {
      if (p.children[j].tagName !== "#TEXT") return p.children[j];
    }
    return null;
  }
  get childNodes() { return this.children; }

  appendChild(c: MiniElement) {
    if (!c) return c;
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    c.parentElement = this;
    this.children.push(c);
    if (c.tagName === "STYLE") markStyleDirty();
    else markDomDirty();
    return c;
  }
  prepend(...nodes: any[]) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (typeof n === "string") { this._text = n + this._text; continue; }
      if (n.parentNode) n.parentNode.removeChild(n);
      n.parentNode = this;
      n.parentElement = this;
      this.children.unshift(n);
    }
    markDomDirty();
  }
  append(...nodes: any[]) {
    for (const n of nodes) {
      if (typeof n === "string") this._text += n;
      else if (n) this.appendChild(n);
    }
  }
  insertBefore(n: MiniElement, ref: MiniElement | null) {
    if (!ref) return this.appendChild(n);
    if (n.parentNode) n.parentNode.removeChild(n);
    const idx = this.children.indexOf(ref);
    n.parentNode = this;
    n.parentElement = this;
    if (idx >= 0) this.children.splice(idx, 0, n);
    else this.children.push(n);
    markDomDirty();
    return n;
  }
  removeChild(c: MiniElement) {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
      c.parentElement = null;
      markDomDirty();
    }
    return c;
  }
  remove() { this.parentNode?.removeChild(this); }
  before(...nodes: any[]) {
    if (!this.parentNode) return;
    for (const n of nodes) if (n && typeof n !== "string") this.parentNode.insertBefore(n, this);
  }
  after(...nodes: any[]) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    const next = idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
    for (const n of nodes) if (n && typeof n !== "string") this.parentNode.insertBefore(n, next);
  }
  replaceChildren(...nodes: any[]) {
    this.children.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  setAttribute(k: string, v: string) {
    const sv = String(v);
    if (this.attributesMap.get(k) === sv) return;
    this.attributesMap.set(k, sv);
    if (k === "id") this.id = sv;
    else if (k === "class") this.className = sv;
    else if (k === "style") this.style.cssText = sv;
    else if (k === "hidden") this.hidden = true;
    else if (k === "disabled") this.disabled = true;
    else if (k === "checked") this.checked = sv !== "false";
    else if (k === "value") this.value = sv;
    else if (k === "type") this.type = sv;
    else if (k === "min") this.min = sv;
    else if (k === "max") this.max = sv;
    else if (k === "step") this.step = sv;
    else if (k === "placeholder") this.placeholder = sv;
    else if (k.startsWith("data-")) {
      const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[dk] = sv;
    }
    markDomDirty();
  }
  getAttribute(k: string) {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    return this.attributesMap.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributesMap.delete(k);
    if (k === "hidden") this.hidden = false;
    else if (k === "disabled") this.disabled = false;
    markDomDirty();
  }
  hasAttribute(k: string) { return this.attributesMap.has(k) || (k === "hidden" && this.hidden) || (k === "disabled" && this.disabled); }
  cloneNode(deep = false): MiniElement {
    const cl = this.tagName === "CANVAS" ? new MiniCanvasElement() : new MiniElement(this.tagName);
    cl.id = this.id;
    cl.className = this.className;
    cl._text = this._text;
    for (const [k, v] of this.attributesMap) cl.attributesMap.set(k, v);
    if (deep) {
      for (const c of this.children) cl.appendChild(c.cloneNode(true));
    }
    return cl;
  }
  toggleAttribute(k: string, force?: boolean) {
    const on = force !== undefined ? !!force : !this.hasAttribute(k);
    if (on) this.setAttribute(k, "");
    else this.removeAttribute(k);
    return on;
  }
  focus() {}
  blur() {}
  click() {
    this.dispatchEvent({ type: "click", bubbles: true, target: this, button: 0 });
  }
  setPointerCapture(_id: number) {}
  releasePointerCapture(_id: number) {}
  requestPointerLock() {}
  override dispatchEvent(ev: any): boolean {
    if (!ev || !ev.type) return true;
    if (!ev.target) ev.target = this;
    const ok = super.dispatchEvent(ev);
    if (ev.bubbles && !ev._stopped) {
      if (this.parentElement) {
        this.parentElement.dispatchEvent(ev);
      } else if (this === docRoot) {
        docObj?.dispatchEvent(ev);
        winObj?.dispatchEvent(ev);
      }
    }
    return ok;
  }
  getBoundingClientRect() {
    if (this._layoutRect) {
      const [x, y, w, h] = this._layoutRect;
      return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y };
    }
    return { left: 0, top: 0, right: viewW, bottom: viewH, width: viewW, height: viewH, x: 0, y: 0 };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }
  matches(sel: string): boolean {
    for (const rawPart of sel.split(",")) {
      const s = rawPart.trim();
      if (!s) continue;
      // Handle descendant/child combinators by matching the rightmost simple selector
      const segs = s.split(/[\s>]+/).filter(Boolean);
      const leaf = segs[segs.length - 1];
      if (!this._matchesSimple(leaf)) continue;
      if (segs.length === 1) return true;
      let cur = this.parentElement;
      let idx = segs.length - 2;
      while (cur && idx >= 0) {
        if (cur._matchesSimple(segs[idx])) idx--;
        cur = cur.parentElement;
      }
      if (idx < 0) return true;
    }
    return false;
  }
  _matchesSimple(s: string): boolean {
    if (!s || s === "*") return true;
    // Parse optional tag + any number of #id, .class, [attr=val]
    let rest = s;
    const tagM = rest.match(/^([a-zA-Z][a-zA-Z0-9_-]*)/);
    if (tagM) {
      if (tagM[1].toUpperCase() !== this.tagName) return false;
      rest = rest.slice(tagM[1].length);
    }
    const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
    let m: RegExpExecArray | null;
    let matchedAny = !!tagM;
    while ((m = tokenRe.exec(rest)) !== null) {
      matchedAny = true;
      if (m[1] !== undefined) {
        if (this.id !== m[1]) return false;
      } else if (m[2] !== undefined) {
        if (!this.classList.contains(m[2])) return false;
      } else if (m[3] !== undefined) {
        const val = this.getAttribute(m[3]);
        if (m[4] !== undefined ? val !== m[4] : val === null) return false;
      }
    }
    return matchedAny;
  }
  closest(sel: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(sel: string): MiniElement | null {
    for (const c of this.children) {
      if (c.matches(sel)) return c;
      const found = c.querySelector(sel);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniElement) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  getElementsByTagName(tag: string) { return this.querySelectorAll(tag); }
  getElementsByClassName(cls: string) { return this.querySelectorAll("." + cls); }
}

function parseHtmlInto(parent: MiniElement, html: string) {
  // 1. Extract <style>...</style> blocks into real STYLE nodes so '>' inside CSS never breaks tag parsing!
  const styleBodies: string[] = [];
  let cleanHtml = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
    styleBodies.push(css);
    return "";
  });
  for (const css of styleBodies) {
    const st = new MiniElement("STYLE");
    st._text = css;
    parent.appendChild(st);
    markStyleDirty();
  }
  // 2. Keep <svg> inner children (e.g. Derby's <path id="dz-front"/>) parsed as real DOM nodes!
  // 3. Lightweight HTML fragment parser (tags, attrs, text)
  const stack: MiniElement[] = [parent];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  const voids = new Set(["BR", "HR", "IMG", "INPUT", "META", "LINK", "SOURCE"]);
  while ((m = re.exec(cleanHtml)) !== null) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const tag = m[2].toUpperCase();
      const el = tag === "CANVAS" ? new MiniCanvasElement() : tag === "IMG" ? (new MiniImage() as any) : new MiniElement(tag);
      const attrStr = m[3] || "";
      const are = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = are.exec(attrStr)) !== null) {
        el.setAttribute(am[1], am[2] ?? am[3] ?? am[4] ?? "");
      }
      top.appendChild(el);
      if (!m[4] && !voids.has(tag)) stack.push(el);
    } else if (m[5]) {
      const txt = m[5].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ");
      if (txt.trim()) {
        if (top.children.length > 0) {
          const tn = new MiniElement("#TEXT");
          tn._text = txt.trim();
          top.appendChild(tn);
        } else {
          top._text += (top._text ? " " : "") + txt.trim();
        }
      }
    }
  }
}

class MiniPath2D {
  _d = "";
  constructor(d?: string | MiniPath2D) {
    if (typeof d === "string") this._d = d;
    else if (d && typeof d._d === "string") this._d = d._d;
  }
  moveTo(x: number, y: number) { this._d += ` M${x} ${y}`; }
  lineTo(x: number, y: number) { this._d += ` L${x} ${y}`; }
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) { this._d += ` Q${cpx} ${cpy} ${x} ${y}`; }
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) { this._d += ` C${cp1x} ${cp1y} ${cp2x} ${cp2y} ${x} ${y}`; }
  closePath() { this._d += " Z"; }
  rect(x: number, y: number, w: number, h: number) { this._d += ` M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`; }
  addPath(other: MiniPath2D) { if (other?._d) this._d += " " + other._d; }
}

class MiniCanvas2DContext {
  _ops: any[] = [];
  _fillStyle: any = "#ffffff";
  _strokeStyle: any = "#ffffff";
  _lineWidth = 1;
  _lineCap = "butt";
  _lineJoin = "miter";
  _font = "16px sans-serif";
  _textAlign = "left";
  _textBaseline = "alphabetic";
  _globalAlpha = 1;
  _dirty = true;
  canvas: MiniCanvasElement;

  constructor(canvas: MiniCanvasElement) { this.canvas = canvas; }
  get fillStyle() { return this._fillStyle; }
  set fillStyle(v: any) {
    this._fillStyle = v;
    if (typeof v === "string") this._ops.push(["fillStyle", v]);
    else if (v && v._rgrad) this._ops.push(["rgrad", v.x1, v.y1, v.r1, v.stops.length >= 2 ? v.stops : [[0, v.c0], [1, v.c1]]]);
    else if (v && v._grad) this._ops.push(["grad", v.x0, v.y0, v.x1, v.y1, v.stops.length >= 2 ? v.stops : [[0, v.c0], [1, v.c1]]]);
  }
  get strokeStyle() { return this._strokeStyle; }
  set strokeStyle(v: any) { this._strokeStyle = v; if (typeof v === "string") this._ops.push(["strokeStyle", v]); }
  get lineWidth() { return this._lineWidth; }
  set lineWidth(v: number) { this._lineWidth = v; this._ops.push(["lineWidth", v]); }
  get lineCap() { return this._lineCap; }
  set lineCap(v: string) { this._lineCap = v; this._ops.push(["lineCap", v]); }
  get lineJoin() { return this._lineJoin; }
  set lineJoin(v: string) { this._lineJoin = v; this._ops.push(["lineJoin", v]); }
  get font() { return this._font; }
  set font(v: string) {
    this._font = v;
    const m = String(v).match(/(\d+(?:\.\d+)?)px/);
    const sz = m ? parseFloat(m[1]) : 16;
    const bold = /bold|[6-9]00/i.test(v);
    this._ops.push(["font", sz, bold]);
  }
  get textAlign() { return this._textAlign; }
  set textAlign(v: string) { this._textAlign = v; this._ops.push(["textAlign", v]); }
  get textBaseline() { return this._textBaseline; }
  set textBaseline(v: string) { this._textBaseline = v; this._ops.push(["textBaseline", v]); }
  get globalAlpha() { return this._globalAlpha; }
  set globalAlpha(v: number) { this._globalAlpha = v; this._ops.push(["globalAlpha", v]); }

  fillRect(x: number, y: number, w: number, h: number) { this._ops.push(["fillRect", x, y, w, h]); this._dirty = true; }
  clearRect(x: number, y: number, w: number, h: number) {
    if (x <= 0 && y <= 0 && w >= this.canvas.width && h >= this.canvas.height) {
      this._ops.length = 0;
    }
    this._ops.push(["clearRect", x, y, w, h]);
    this._dirty = true;
  }
  strokeRect(x: number, y: number, w: number, h: number) { this._ops.push(["strokeRect", x, y, w, h]); this._dirty = true; }
  fillText(t: string, x: number, y: number) { this._ops.push(["fillText", String(t), x, y]); this._dirty = true; }
  strokeText(t: string, x: number, y: number) { this._ops.push(["strokeText", String(t), x, y]); this._dirty = true; }
  measureText(t: string) { return { width: String(t).length * 9 }; }
  beginPath() { this._ops.push(["beginPath"]); }
  closePath() { this._ops.push(["closePath"]); }
  moveTo(x: number, y: number) { this._ops.push(["moveTo", x, y]); }
  lineTo(x: number, y: number) { this._ops.push(["lineTo", x, y]); }
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) { this._ops.push(["quadraticCurveTo", cpx, cpy, x, y]); }
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) { this._ops.push(["bezierCurveTo", cp1x, cp1y, cp2x, cp2y, x, y]); }
  arc(x: number, y: number, r: number, s = 0, e = Math.PI * 2, ccw = false) { this._ops.push(["arc", x, y, r, s, e, !!ccw]); }
  arcTo(x1: number, y1: number, x2: number, y2: number, _r: number) { this._ops.push(["quadraticCurveTo", x1, y1, x2, y2]); }
  ellipse(x: number, y: number, rx: number, ry = rx) { this._ops.push(["ellipse", x, y, rx, ry]); }
  rect(x: number, y: number, w: number, h: number) { this._ops.push(["rect", x, y, w, h]); }
  roundRect(x: number, y: number, w: number, h: number, r: any = 0) {
    const rv = Array.isArray(r) ? (r[0] || 0) : (Number(r) || 0);
    this._ops.push(["roundRect", x, y, w, h, rv]);
  }
  clip() {}
  setLineDash() {}
  getLineDash() { return []; }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) { this._ops.push(["transform", a, b, c, d, e, f]); }
  resetTransform() { this._ops.push(["setTransform", 1, 0, 0, 1, 0, 0]); }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) { this._ops.push(["setTransform", a, b, c, d, e, f]); }
  save() { this._ops.push(["save"]); }
  restore() { this._ops.push(["restore"]); }
  translate(x: number, y: number) { this._ops.push(["translate", x, y]); }
  rotate(rad: number) { this._ops.push(["rotate", rad]); }
  scale(x: number, y: number) { this._ops.push(["scale", x, y]); }
  createPattern() { return "#ffffff"; }
  shadowColor = "transparent";
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  miterLimit = 10;
  globalCompositeOperation = "source-over";
  fill(pathOrRule?: any) {
    if (pathOrRule && typeof pathOrRule._d === "string") this._ops.push(["fillPath", pathOrRule._d]);
    else this._ops.push(["fill"]);
    this._dirty = true;
  }
  stroke(path?: any) {
    if (path && typeof path._d === "string") this._ops.push(["strokePath", path._d]);
    else this._ops.push(["stroke"]);
    this._dirty = true;
  }
  drawImage() {}
  createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
    const g: any = {
      _grad: true, x0, y0, x1, y1, c0: "#ffffff", c1: "#000000", stops: [] as [number, string][],
      addColorStop(t: number, c: string) {
        this.stops.push([t, c]);
        if (t <= 0.5) this.c0 = c; else this.c1 = c;
      },
    };
    return g;
  }
  createRadialGradient(_x0: number, _y0: number, _r0: number, x1: number, y1: number, r1: number) {
    return {
      _rgrad: true, x1, y1, r1, c0: "rgba(255,255,255,1)", c1: "rgba(255,255,255,0)", stops: [] as [number, string][],
      addColorStop(t: number, c: string) {
        this.stops.push([t, c]);
        if (t <= 0.35) this.c0 = c; else if (t >= 0.7) this.c1 = c;
      },
    };
  }
  createImageData(w: number, h: number) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  getImageData(_x: number, _y: number, w: number, h: number) { return this.createImageData(w, h); }
  putImageData(img: any) {
    if (img && img.data) {
      this.canvas._rgba = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
      this.canvas._rgbaW = img.width;
      this.canvas._rgbaH = img.height;
      this._dirty = false;
    }
  }
  _rasterize(): { w: number; h: number; rgba: Uint8Array } | null {
    if (!this._dirty && this.canvas._rgba) {
      return { w: this.canvas._rgbaW, h: this.canvas._rgbaH, rgba: this.canvas._rgba };
    }
    const w = Math.max(1, Math.min(this.canvas.width | 0, 1024));
    const h = Math.max(1, Math.min(this.canvas.height | 0, 1024));
    const rgba = __native.renderCanvas2d(this.canvas.width | 0, this.canvas.height | 0, JSON.stringify(this._ops));
    if (rgba && rgba.length >= w * h * 4) {
      this.canvas._rgba = rgba;
      this.canvas._rgbaW = w;
      this.canvas._rgbaH = h;
      this._dirty = false;
      return { w, h, rgba };
    }
    return null;
  }
}

export class MiniCanvasElement extends MiniElement {
  width = 300;
  height = 150;
  _ctx2d: MiniCanvas2DContext | null = null;
  _rgba: Uint8Array | null = null;
  _rgbaW = 0;
  _rgbaH = 0;

  constructor() { super("CANVAS"); }
  getContext(type: string) {
    if (type === "2d") {
      if (!this._ctx2d) this._ctx2d = new MiniCanvas2DContext(this);
      return this._ctx2d;
    }
    return null;
  }
  toDataURL() { return "data:image/png;base64,"; }
}

export class MiniImage extends MiniEventTarget {
  _src = "";
  width = 0;
  height = 0;
  naturalWidth = 0;
  naturalHeight = 0;
  complete = false;
  crossOrigin = "";
  _rgba: Uint8Array | null = null;
  onload: ((ev?: any) => void) | null = null;
  onerror: ((ev?: any) => void) | null = null;
  style: any = new MiniStyle();
  classList = new MiniClassList(this as any);
  private _loadPromise: Promise<void> | null = null;
  cloneNode() {
    const cl = new MiniImage();
    cl._src = this._src; cl.width = this.width; cl.height = this.height;
    cl.naturalWidth = this.naturalWidth; cl.naturalHeight = this.naturalHeight;
    cl._rgba = this._rgba; cl.complete = this.complete;
    return cl;
  }
  setAttribute(k: string, v: string) { if (k === "src") this.src = v; }
  getAttribute(k: string) { return k === "src" ? this._src : null; }
  removeAttribute() {}

  decode(): Promise<void> {
    if (this.complete) return Promise.resolve();
    if (!this._loadPromise) {
      this._loadPromise = new Promise((ok, err) => {
        this.addEventListener("load", () => ok());
        this.addEventListener("error", (e: any) => err(e));
      });
    }
    return this._loadPromise;
  }

  get src() { return this._src; }
  set src(url: string) {
    this._src = String(url || "");
    if (!this._src) return;
    nativeFetch(this._src)
      .then((res) => res.arrayBuffer())
      .then((ab) => decodeImageBytes(new Uint8Array(ab), 512))
      .then(({ w, h, rgba }) => {
        if (w > 0 && h > 0) {
          this.width = this.naturalWidth = w;
          this.height = this.naturalHeight = h;
          this._rgba = rgba;
          this.complete = true;
          this.dispatchEvent({ type: "load", target: this });
        } else {
          this.dispatchEvent({ type: "error", target: this });
        }
      })
      .catch((e) => {
        logErr("Image", e);
        this.dispatchEvent({ type: "error", target: this });
      });
  }
}

// Silent low-overhead AudioContext stub (zero audio thread stutter!)
class MiniAudioParam {
  value = 0;
  setValueAtTime(v: number) { this.value = v; return this; }
  linearRampToValueAtTime(v: number) { this.value = v; return this; }
  exponentialRampToValueAtTime(v: number) { this.value = v; return this; }
  setTargetAtTime(v: number) { this.value = v; return this; }
  cancelScheduledValues() { return this; }
}
class MiniAudioNode {
  gain = new MiniAudioParam();
  frequency = new MiniAudioParam();
  detune = new MiniAudioParam();
  Q = new MiniAudioParam();
  playbackRate = new MiniAudioParam();
  pan = new MiniAudioParam();
  threshold = new MiniAudioParam();
  knee = new MiniAudioParam();
  ratio = new MiniAudioParam();
  attack = new MiniAudioParam();
  release = new MiniAudioParam();
  delayTime = new MiniAudioParam();
  curve: Float32Array | null = null;
  oversample = "none";
  type = "sine";
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  buffer: any = null;
  fftSize = 256;
  frequencyBinCount = 128;
  getByteFrequencyData(a: Uint8Array) { a?.fill(0); }
  getByteTimeDomainData(a: Uint8Array) { a?.fill(128); }
  connect(dest: any) { return dest || this; }
  disconnect() {}
  start() {}
  stop() {}
  addEventListener() {}
  removeEventListener() {}
}
class MiniAudioContext extends MiniEventTarget {
  state = "running";
  sampleRate = 44100;
  currentTime = 0;
  destination = new MiniAudioNode();
  listener = { positionX: new MiniAudioParam(), positionY: new MiniAudioParam(), positionZ: new MiniAudioParam(), setPosition() {}, setOrientation() {} };
  resume() { this.state = "running"; return Promise.resolve(); }
  suspend() { this.state = "suspended"; return Promise.resolve(); }
  close() { this.state = "closed"; return Promise.resolve(); }
  createGain() { return new MiniAudioNode(); }
  createOscillator() { return new MiniAudioNode(); }
  createBiquadFilter() { return new MiniAudioNode(); }
  createStereoPanner() { return new MiniAudioNode(); }
  createPanner() { return new MiniAudioNode(); }
  createDynamicsCompressor() { return new MiniAudioNode(); }
  createWaveShaper() { return new MiniAudioNode(); }
  createConvolver() { return new MiniAudioNode(); }
  createDelay() { return new MiniAudioNode(); }
  createAnalyser() { return new MiniAudioNode(); }
  createChannelSplitter() { return new MiniAudioNode(); }
  createChannelMerger() { return new MiniAudioNode(); }
  createBufferSource() { return new MiniAudioNode(); }
  createBuffer(ch: number, len: number, sr: number) {
    const chs = Array.from({ length: Math.max(1, ch | 0) }, () => new Float32Array(Math.max(1, len | 0)));
    return {
      numberOfChannels: chs.length,
      length: chs[0].length,
      sampleRate: sr || 44100,
      duration: chs[0].length / (sr || 44100),
      getChannelData: (i: number) => chs[i] || chs[0],
      copyToChannel(src: Float32Array, chIdx: number, startInChannel = 0) {
        const dst = chs[chIdx] || chs[0];
        if (!src || !dst) return;
        const off = Math.max(0, startInChannel | 0);
        const n = Math.min(src.length, dst.length - off);
        for (let i = 0; i < n; i++) dst[off + i] = src[i];
      },
      copyFromChannel(dst: Float32Array, chIdx: number, startInChannel = 0) {
        const src = chs[chIdx] || chs[0];
        if (!src || !dst) return;
        const off = Math.max(0, startInChannel | 0);
        const n = Math.min(dst.length, src.length - off);
        for (let i = 0; i < n; i++) dst[i] = src[off + i];
      },
    };
  }
  decodeAudioData(_ab: ArrayBuffer, ok?: Function) {
    const buf = this.createBuffer(1, 1024, 44100);
    if (ok) ok(buf);
    return Promise.resolve(buf);
  }
}

// ---------------------------------------------------------------------------
// Install Globals
// ---------------------------------------------------------------------------
export let docRoot: MiniElement;
export let docBody: MiniElement;
export let docHead: MiniElement;
export let docObj: any;
export let winObj: any;

export function resetDocumentHtml(html: string) {
  docBody.children.length = 0;
  docBody._text = "";
  docBody.className = "";
  docBody.style.cssText = "";
  docHead.children.length = 0;
  docRoot.className = "";
  docRoot.style.cssText = "";

  // Parse <head> styles & <link rel="stylesheet"> so PocketJS CSS engine sees all stylesheets!
  const headM = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
  if (headM) {
    const cleanHead = headM[1].replace(/<script[\s\S]*?<\/script>/gi, "");
    parseHtmlInto(docHead, cleanHead);
  }

  const bodyM = html.match(/<body([^>]*)>([\s\S]*?)<\/body>/i);
  if (bodyM) {
    const clsM = bodyM[1].match(/class\s*=\s*["']([^"']*)["']/i);
    if (clsM) docBody.className = clsM[1];
    const clean = bodyM[2].replace(/<script[\s\S]*?<\/script>/gi, "");
    parseHtmlInto(docBody, clean);
  }
  // Extract <script type="application/json" id="..."> blocks (e.g. Bull's #game-tuning!)
  const jsonRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let jm: RegExpExecArray | null;
  while ((jm = jsonRe.exec(html)) !== null) {
    if (/type\s*=\s*["']application\/json["']/i.test(jm[1])) {
      const idM = jm[1].match(/id\s*=\s*["']([^"']+)["']/i);
      const el = new MiniElement("SCRIPT");
      if (idM) el.id = idM[1];
      el._text = jm[2];
      docBody.appendChild(el);
    }
  }
  markStyleDirty();
}

export function installBrowserGlobals() {
  const g: any = globalThis;

  // Standalone JSC on Android has no GLib/CFRunLoop to pump JSC's DeferredWorkTimer,
  // so async WebAssembly.compile/instantiate hangs forever! Wrap synchronous Module/Instance instead.
  if (g.WebAssembly && typeof g.WebAssembly.Module === "function") {
    const WA = g.WebAssembly;
    WA.compile = async (bytes: BufferSource) => new WA.Module(bytes);
    WA.instantiate = async (src: any, imports?: any) => {
      if (src instanceof WA.Module) {
        return new WA.Instance(src, imports);
      }
      const mod = new WA.Module(src);
      const instance = new WA.Instance(mod, imports);
      return { module: mod, instance };
    };
    WA.compileStreaming = async (resPromise: any) => {
      const res = await resPromise;
      return new WA.Module(await res.arrayBuffer());
    };
    WA.instantiateStreaming = async (resPromise: any, imports?: any) => {
      const res = await resPromise;
      return WA.instantiate(await res.arrayBuffer(), imports);
    };
  }

  g.console = {
    log: (...a: any[]) => __native.log(0, a.map(String).join(" ")),
    info: (...a: any[]) => __native.log(0, a.map(String).join(" ")),
    warn: (...a: any[]) => __native.log(1, a.map(String).join(" ")),
    error: (...a: any[]) => __native.log(2, a.map(String).join(" ")),
    debug: () => {},
  };

  g.performance = {
    now: () => __native.now(),
    timeOrigin: Date.now(),
  };

  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    const id = rafSeq++;
    rafMap.set(id, cb);
    return id;
  };
  g.cancelAnimationFrame = (id: number) => { rafMap.delete(id); };
  g.setTimeout = (cb: any, ms = 0, ...args: any[]) => {
    const id = timerSeq++;
    timers.set(id, { id, cb: typeof cb === "function" ? cb : () => {}, args, fireAt: __native.now() + Math.max(0, Number(ms) || 0), interval: 0 });
    return id;
  };
  g.clearTimeout = (id: number) => { timers.delete(id); };
  g.setInterval = (cb: any, ms = 16, ...args: any[]) => {
    const id = timerSeq++;
    const iv = Math.max(4, Number(ms) || 16);
    timers.set(id, { id, cb: typeof cb === "function" ? cb : () => {}, args, fireAt: __native.now() + iv, interval: iv });
    return id;
  };
  g.clearInterval = (id: number) => { timers.delete(id); };
  g.queueMicrotask = (fn: () => void) => { microtasks.push(fn); };

  g.URL = MiniURL;
  g.URLSearchParams = MiniURLSearchParams;
  g.Blob = MiniBlob;
  g.Headers = class MiniHeaders {
    private m = new Map<string, string>();
    constructor(init?: any) {
      if (init && typeof init === "object") {
        if (init instanceof MiniHeaders) {
          for (const [k, v] of init.m) this.m.set(k, v);
        } else {
          for (const k of Object.keys(init)) this.m.set(k.toLowerCase(), String(init[k]));
        }
      }
    }
    get(k: string) { return this.m.get(k.toLowerCase()) ?? null; }
    set(k: string, v: string) { this.m.set(k.toLowerCase(), String(v)); }
    append(k: string, v: string) { this.m.set(k.toLowerCase(), String(v)); }
    has(k: string) { return this.m.has(k.toLowerCase()); }
    delete(k: string) { this.m.delete(k.toLowerCase()); }
    forEach(cb: (v: string, k: string) => void) { for (const [k, v] of this.m) cb(v, k); }
  };
  g.Request = class MiniRequest {
    url: string;
    method: string;
    headers: any;
    credentials: string;
    constructor(input: any, init: any = {}) {
      this.url = typeof input === "string" ? input : input?.url || String(input);
      this.method = init.method || "GET";
      this.headers = new g.Headers(init.headers);
      this.credentials = init.credentials || "same-origin";
    }
  };
  g.Response = class MiniResponse {
    private _bytes: Uint8Array;
    status: number;
    ok: boolean;
    headers: any;
    constructor(body: any, init: any = {}) {
      this.status = init.status ?? 200;
      this.ok = this.status >= 200 && this.status < 300;
      this.headers = new g.Headers(init.headers);
      if (body instanceof Uint8Array) this._bytes = body;
      else if (body instanceof ArrayBuffer) this._bytes = new Uint8Array(body);
      else if (body instanceof MiniBlob) this._bytes = body._bytes;
      else this._bytes = utf8Encode(String(body ?? ""));
    }
    async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength); }
    async text() { return utf8Decode(this._bytes); }
    async json() { return JSON.parse(utf8Decode(this._bytes)); }
    async blob() { return new MiniBlob([this._bytes]); }
  };
  g.FileReader = class MiniFileReader extends MiniEventTarget {
    result: any = null;
    onload: any = null;
    onloadend: any = null;
    onerror: any = null;
    readAsArrayBuffer(blob: any) {
      queueMicrotask(() => {
        const b = blob?._bytes instanceof Uint8Array ? blob._bytes : new Uint8Array(0);
        this.result = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        this.dispatchEvent({ type: "load", target: this });
        this.dispatchEvent({ type: "loadend", target: this });
      });
    }
    readAsDataURL(blob: any) {
      queueMicrotask(() => {
        const b = blob?._bytes instanceof Uint8Array ? blob._bytes : new Uint8Array(0);
        let s = "";
        for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
        this.result = `data:${blob?.type || "application/octet-stream"};base64,${g.btoa(s)}`;
        this.dispatchEvent({ type: "load", target: this });
        this.dispatchEvent({ type: "loadend", target: this });
      });
    }
  };
  g.XMLHttpRequest = class MiniXHR extends MiniEventTarget {
    readyState = 0;
    status = 0;
    responseType = "";
    response: any = null;
    responseText = "";
    _url = "";
    onload: any = null;
    onerror: any = null;
    open(_m: string, url: string) { this._url = url; this.readyState = 1; }
    setRequestHeader() {}
    send() {
      nativeFetch(this._url)
        .then(async (r) => {
          this.status = r.status;
          this.readyState = 4;
          if (this.responseType === "arraybuffer") this.response = await r.arrayBuffer();
          else if (this.responseType === "blob") this.response = await r.blob();
          else if (this.responseType === "json") this.response = await r.json();
          else { this.responseText = await r.text(); this.response = this.responseText; }
          this.dispatchEvent({ type: "load", target: this });
        })
        .catch((e) => {
          this.readyState = 4;
          this.dispatchEvent({ type: "error", target: this, error: e });
        });
    }
    abort() {}
  };
  g.DOMException = class extends Error { constructor(m?: string, n?: string) { super(m); this.name = n || "DOMException"; } };
  if (typeof g.structuredClone !== "function") {
    const cloneVal = (v: any, seen = new Map<any, any>()): any => {
      if (v === null || typeof v !== "object") return v;
      if (seen.has(v)) return seen.get(v);
      if (v instanceof ArrayBuffer) return v.slice(0);
      if (ArrayBuffer.isView(v)) {
        const Ctor = (v as any).constructor;
        return new Ctor(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
      }
      if (v instanceof Date) return new Date(v.getTime());
      if (v instanceof Map) {
        const m = new Map();
        seen.set(v, m);
        v.forEach((val, key) => m.set(cloneVal(key, seen), cloneVal(val, seen)));
        return m;
      }
      if (v instanceof Set) {
        const s = new Set();
        seen.set(v, s);
        v.forEach((val) => s.add(cloneVal(val, seen)));
        return s;
      }
      if (Array.isArray(v)) {
        const arr: any[] = [];
        seen.set(v, arr);
        for (let i = 0; i < v.length; i++) arr[i] = cloneVal(v[i], seen);
        return arr;
      }
      const out: Record<string, any> = {};
      seen.set(v, out);
      for (const k of Object.keys(v)) out[k] = cloneVal(v[k], seen);
      return out;
    };
    g.structuredClone = (v: any) => cloneVal(v);
  }
  if (!g.crypto) {
    g.crypto = {
      getRandomValues(arr: Uint8Array) { for (let i = 0; i < arr.length; i++) arr[i] = (Math.random() * 256) | 0; return arr; },
      randomUUID: () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === "x" ? r : (r & 3) | 8).toString(16); }),
    };
  }
  g.fetch = nativeFetch;
  g.Image = MiniImage;
  g.HTMLImageElement = MiniImage;
  g.HTMLCanvasElement = MiniCanvasElement;
  g.HTMLElement = MiniElement;
  g.Element = MiniElement;
  g.EventTarget = MiniEventTarget;
  g.AudioContext = MiniAudioContext;
  g.webkitAudioContext = MiniAudioContext;
  g.Audio = class { src = ""; volume = 1; loop = false; play() { return Promise.resolve(); } pause() {} addEventListener() {} };

  g.createImageBitmap = async (src: any) => {
    if (src instanceof MiniBlob) {
      const { w, h, rgba } = await decodeImageBytes(src._bytes, 512);
      return { width: w, height: h, _rgba: rgba, close() {} };
    }
    if (src instanceof MiniImage && src._rgba) {
      return { width: src.width, height: src.height, _rgba: src._rgba, close() {} };
    }
    if (src instanceof MiniCanvasElement) {
      const r = src._ctx2d?._rasterize();
      if (r) return { width: r.w, height: r.h, _rgba: r.rgba, close() {} };
    }
    return { width: 1, height: 1, _rgba: new Uint8Array([255, 255, 255, 255]), close() {} };
  };

  g.TextDecoder = class {
    decode(buf?: any) {
      if (!buf) return "";
      const u8 = buf instanceof Uint8Array ? buf : ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf);
      return utf8Decode(u8);
    }
  };
  g.TextEncoder = class { encode(s = "") { return utf8Encode(s); } };
  g.atob = (s: string) => {
    const b = decodeBase64(s);
    let out = "";
    for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
    return out;
  };
  g.btoa = (s: string) => {
    let out = "";
    for (let i = 0; i < s.length; i += 3) {
      const a = s.charCodeAt(i), b = i + 1 < s.length ? s.charCodeAt(i + 1) : 0, c = i + 2 < s.length ? s.charCodeAt(i + 2) : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] + (i + 1 < s.length ? B64[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < s.length ? B64[c & 63] : "=");
    }
    return out;
  };

  g.Event = class {
    type: string;
    bubbles: boolean;
    defaultPrevented = false;
    constructor(t: string, init: any = {}) { this.type = t; this.bubbles = !!init.bubbles; }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() {}
  };
  g.CustomEvent = class extends g.Event {
    detail: any;
    constructor(t: string, init: any = {}) { super(t, init); this.detail = init.detail; }
  };
  g.KeyboardEvent = class extends g.Event {
    key: string; code: string; repeat: boolean;
    constructor(t: string, init: any = {}) { super(t, init); this.key = init.key || ""; this.code = init.code || ""; this.repeat = !!init.repeat; }
  };
  g.PointerEvent = class extends g.Event {
    clientX: number; clientY: number; pageX: number; pageY: number; screenX: number; screenY: number;
    pointerId: number; button: number; buttons: number; pointerType: string; movementX: number; movementY: number;
    constructor(t: string, init: any = {}) {
      super(t, init);
      this.clientX = Number(init.clientX) || 0;
      this.clientY = Number(init.clientY) || 0;
      this.pageX = init.pageX !== undefined ? Number(init.pageX) : this.clientX;
      this.pageY = init.pageY !== undefined ? Number(init.pageY) : this.clientY;
      this.screenX = this.clientX;
      this.screenY = this.clientY;
      this.pointerId = init.pointerId || 1; this.button = init.button || 0; this.buttons = init.buttons || 0;
      this.pointerType = init.pointerType || "mouse";
      this.movementX = Number(init.movementX) || 0; this.movementY = Number(init.movementY) || 0;
    }
  };
  g.MouseEvent = g.PointerEvent;
  g.WheelEvent = class extends g.Event {
    deltaY: number; deltaX: number;
    constructor(t: string, init: any = {}) { super(t, init); this.deltaY = init.deltaY || 0; this.deltaX = init.deltaX || 0; }
  };

  g.Path2D = MiniPath2D;
  g.OffscreenCanvas = class extends MiniCanvasElement {
    constructor(w = 300, h = 150) { super(); this.width = w; this.height = h; }
  };
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  g.MutationObserver = class { observe() {} disconnect() {} };
  if (!g.MessageChannel) {
    g.MessageChannel = class {
      port1: any;
      port2: any;
      constructor() {
        const p1 = Object.assign(new MiniEventTarget(), {
          onmessage: null as any,
          start() {},
          close() {},
          postMessage(data: any) {
            queueMicrotask(() => p2.dispatchEvent({ type: "message", data }));
          },
        });
        const p2 = Object.assign(new MiniEventTarget(), {
          onmessage: null as any,
          start() {},
          close() {},
          postMessage(data: any) {
            queueMicrotask(() => p1.dispatchEvent({ type: "message", data }));
          },
        });
        this.port1 = p1;
        this.port2 = p2;
      }
    };
  }
  class MiniAbortSignal extends MiniEventTarget {
    aborted = false;
    reason: any = undefined;
    onabort: any = null;
    static any(signals: any[]) {
      const s = new MiniAbortSignal();
      for (const sig of signals || []) if (sig?.aborted) { s.aborted = true; s.reason = sig.reason; }
      return s;
    }
    static timeout(_ms: number) { return new MiniAbortSignal(); }
    static abort(r?: any) { const s = new MiniAbortSignal(); s.aborted = true; s.reason = r; return s; }
  }
  g.AbortSignal = MiniAbortSignal;
  g.AbortController = class {
    signal = new MiniAbortSignal();
    abort(r?: any) {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = r;
      this.signal.dispatchEvent({ type: "abort" });
    }
  };

  // LocalStorage in memory
  const store = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => store.get(String(k)) ?? null,
    setItem: (k: string, v: string) => store.set(String(k), String(v)),
    removeItem: (k: string) => store.delete(String(k)),
    clear: () => store.clear(),
  };
  g.sessionStorage = g.localStorage;

  // Document & Window
  docRoot = new MiniElement("HTML");
  docHead = new MiniElement("HEAD");
  docBody = new MiniElement("BODY");
  docRoot.appendChild(docHead);
  docRoot.appendChild(docBody);

  const doc = Object.assign(new MiniEventTarget(), {
    nodeType: 9,
    documentElement: docRoot,
    head: docHead,
    body: docBody,
    hidden: false,
    visibilityState: "visible",
    pointerLockElement: null,
    readyState: "complete",
    fonts: { ready: Promise.resolve() },
    createElement(tag: string) {
      const u = String(tag).toUpperCase();
      if (u === "CANVAS") return new MiniCanvasElement();
      if (u === "IMG") return new MiniImage();
      return new MiniElement(u);
    },
    createElementNS(_ns: string, tag: string) { return this.createElement(tag); },
    createTextNode(t: string) { const e = new MiniElement("#TEXT"); e._text = String(t); return e; },
    getElementById(id: string) { return docRoot.querySelector("#" + id); },
    querySelector(sel: string) { return docRoot.querySelector(sel); },
    querySelectorAll(sel: string) { return docRoot.querySelectorAll(sel); },
    getElementsByTagName(tag: string) { return docRoot.querySelectorAll(tag); },
    getElementsByClassName(cls: string) { return docRoot.querySelectorAll("." + cls); },
    createRange() {
      return {
        selectNodeContents() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
        getClientRects: () => [{ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }],
      };
    },
    exitPointerLock() {},
  });
  docObj = doc;

  const winTarget = new MiniEventTarget();
  g.addEventListener = winTarget.addEventListener.bind(winTarget);
  g.removeEventListener = winTarget.removeEventListener.bind(winTarget);
  g.dispatchEvent = winTarget.dispatchEvent.bind(winTarget);
  g.window = g;
  g.self = g;
  g.parent = g;
  g.top = g;
  g.document = doc;
  g.innerWidth = viewW;
  g.innerHeight = viewH;
  g.devicePixelRatio = 1; // Always keep DPR=1 on handheld!
  g.screen = { width: viewW, height: viewH };
  g.location = { href: baseUrl, origin: "https://localhost", pathname: "/", search: "", hash: "", protocol: "https:", host: "localhost", hostname: "localhost" };
  g.navigator = {
    userAgent: "Mozilla/5.0 (Linux; Android 15; Retroid Pocket Duo) ThreeRTFast/1.0",
    language: "en-US",
    languages: ["en-US"],
    hardwareConcurrency: 4,
    maxTouchPoints: 5,
    gpu: {}, // Signal WebGPU presence so games take clean WebGPU path (intercepted by our NativeThreeRenderer!)
    getGamepads: () => [],
  };
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.getComputedStyle = (el: any) => el?.style || {};
  g.postMessage = () => {};
  winObj = g;
}
