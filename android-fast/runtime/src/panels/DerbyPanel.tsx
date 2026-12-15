// Demolition Derby Smash v1 — 1:1 PocketJS Solid JSX + Tailwind Panel.
// Upgraded with:
// - Unobstructed center car showcase in Garage (stats panel tucked neatly on right flank)
// - Real per-car stat values read from #car-stats (using Taffy native widthPct!)
// - Structured 2-line Arena Cards with rival count & vector lock badge
// - Full vector car chassis damage diagram (#dmg SVG paths cached per damage state)
// - SDF-rounded live 2D Radar minimap + native ScrollView for Results table

import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { abgr, tw } from "../pocket_solid";
import {
  clickEl,
  dispatchGameKey,
  elById,
  elText,
  getLoadingProgress,
  isElVisible,
  parseCssPercent,
  qAll,
  qOne,
} from "./dom_bridge";
import { ScrollView, SvgIcon, getCustomCanvasHandle } from "./ui_kit";

interface DerbyLangBtn {
  label: string;
  active: boolean;
  el: any;
}

interface ArenaCard {
  title: string;
  rivals: string;
  lockHint: string;
  active: boolean;
  locked: boolean;
  el: any;
}

interface StatRow {
  label: string;
  pct: number;
}

interface ResultRow {
  cells: string[];
  highlight: boolean;
}

interface DerbySnapshot {
  screen: "loading" | "title" | "garage" | "hud";
  loadPct: number;
  loadLabel: string;
  langs: DerbyLangBtn[];
  muted: boolean;
  // Garage
  points: string;
  carName: string;
  carLock: string;
  carStats: StatRow[];
  arenas: ArenaCard[];
  startDisabled: boolean;
  // HUD
  hpPct: number;
  boostPct: number;
  pts: string;
  clock: string;
  leftText: string;
  countText: string;
  popups: string[];
  hintText: string;
  dmgKey: string;
  dmgCols: [string, string, string, string, string]; // front, left, right, body, rear
  // Modals
  paused: boolean;
  resultsOpen: boolean;
  resPlace: string;
  resTitle: string;
  resSub: string;
  resRows: ResultRow[];
  resTotal: string;
  resHasNext: boolean;
}

function zoneCssColor(id: string): string {
  const el = elById(id);
  const raw = String(el?.style?.fill || el?.getAttribute?.("fill") || el?.className || "");
  if (/crit|red|e11d|ef44|dc26|ff3|dead|d93/i.test(raw)) return "#ef4444";
  if (/warn|amber|orange|f59e|fb92|yellow|dmg|eab/i.test(raw)) return "#f59e0b";
  if (raw.startsWith("#") && raw.length >= 4) return raw;
  return "#22c55e";
}

function getCarDamageTex(cols: [string, string, string, string, string]): number {
  const key = `derby-dmg:${cols.join(",")}`;
  const [front, left, right, body, rear] = cols;
  const ops: any[] = [
    ["scale", 1.6, 1.6],
    // 4 wheels
    ["fillStyle", "#475569"],
    ["beginPath"], ["roundRect", 5, 13, 7, 15, 2], ["fill"],
    ["beginPath"], ["roundRect", 48, 13, 7, 15, 2], ["fill"],
    ["beginPath"], ["roundRect", 5, 70, 7, 15, 2], ["fill"],
    ["beginPath"], ["roundRect", 48, 70, 7, 15, 2], ["fill"],
    // Front hood
    ["fillStyle", front],
    ["fillPath", "M14 5 Q30 0 46 5 L47 27 L13 27 Z"],
    // Left fender
    ["fillStyle", left],
    ["fillPath", "M10 29 L16 29 L16 71 L10 71 Z"],
    // Right fender
    ["fillStyle", right],
    ["fillPath", "M44 29 L50 29 L50 71 L44 71 Z"],
    // Main cabin body
    ["fillStyle", body],
    ["fillPath", "M18 29 L42 29 L42 71 L18 71 Z"],
    // Windshield & rear glass
    ["fillStyle", "#0f172a"],
    ["fillPath", "M20 33 L40 33 L38 41 L22 41 Z M22 61 L38 61 L40 68 L20 68 Z"],
    // Rear bumper
    ["fillStyle", rear],
    ["fillPath", "M13 73 L47 73 L46 94 Q30 99 14 94 Z"],
  ];
  return getCustomCanvasHandle(key, 96, 160, ops);
}

function readStatPct(row: any): number {
  const candidates = [qOne("i", row), qOne(".fill", row), qOne("b", row), ...qAll("div,span,i", row)];
  for (const el of candidates) {
    if (!el || !el.style) continue;
    if (el.style.width) return parseCssPercent(el.style.width);
    const cssV = el.style.getPropertyValue?.("--v") || el.style["--v"] || el.style.getPropertyValue?.("--p") || "";
    if (cssV) return parseCssPercent(cssV);
    const tr = String(el.style.transform || "");
    const m = /scaleX\(\s*([0-9.]+)\s*\)/i.exec(tr);
    if (m) return Math.max(0, Math.min(100, parseFloat(m[1]) * 100));
  }
  // Fallback: check inline style attribute string directly (e.g. style="width:76%")
  const html = String(row.innerHTML || "");
  const wm = /width\s*:\s*([0-9.]+)%/i.exec(html);
  if (wm) return Math.max(0, Math.min(100, parseFloat(wm[1])));
  return 55;
}

function parseArenaCard(b: any): ArenaCard {
  const kids = (b.children || []).map((c: any) => elText(c)).filter(Boolean);
  let title = "";
  let rivals = "";
  let lockHint = "";

  if (kids.length >= 2) {
    title = kids[0];
    for (const k of kids.slice(1)) {
      if (/rival|car|对手|车/i.test(k) && !rivals) rivals = k;
      else if (/finish|unlock|top|pts|lock|解锁|前/i.test(k) || k.includes("🔒")) lockHint = k.replace(/🔒/g, "").trim();
      else if (!rivals) rivals = k;
    }
  } else {
    const raw = elText(b);
    const m = /^(.+?)(\d+\s*(?:rivals?|cars?))(.*)$/i.exec(raw);
    if (m) {
      title = m[1].trim();
      rivals = m[2].trim();
      lockHint = m[3].replace(/🔒/g, "").trim();
    } else {
      title = raw;
    }
  }

  return {
    title: title || "Arena",
    rivals,
    lockHint,
    active: b.classList?.contains("on") || b.classList?.contains("active") || b.classList?.contains("sel"),
    locked: !!b.disabled || b.classList?.contains("locked") || lockHint.length > 0,
    el: b,
  };
}

function readLangs(containerId: string): DerbyLangBtn[] {
  const box = elById(containerId);
  if (!box) return [];
  return qAll("button", box).map((b) => ({
    label: elText(b) || "EN",
    active: b.classList?.contains("on") || b.classList?.contains("active") || b.getAttribute?.("aria-pressed") === "true",
    el: b,
  }));
}

function readDerbyDom(): DerbySnapshot {
  const load = getLoadingProgress();
  const titleEl = elById("title");
  const garageEl = elById("garage");
  const hudEl = elById("hud");
  const pauseEl = elById("pause");
  const resultsEl = elById("results");

  let screen: DerbySnapshot["screen"] = "loading";
  if (isElVisible(hudEl)) screen = "hud";
  else if (isElVisible(garageEl)) screen = "garage";
  else if (isElVisible(titleEl)) screen = "title";
  else if (!load.visible) screen = "title";

  const muteBtn = elById("mute") || elById("mute2");
  const muted = !!(muteBtn?.classList?.contains("off") || muteBtn?.classList?.contains("muted"));

  const carStats: StatRow[] = [];
  const statsBox = elById("car-stats");
  if (statsBox && screen === "garage") {
    for (const r of statsBox.children || []) {
      const lbl = elText(qOne("span", r) || r);
      if (lbl) carStats.push({ label: lbl, pct: readStatPct(r) });
    }
  }

  const arenasBox = elById("arenas");
  const arenas: ArenaCard[] = arenasBox && screen === "garage"
    ? qAll("button", arenasBox).map(parseArenaCard)
    : [];

  const hpFill = elById("hp-fill");
  const boostFill = elById("boost-fill");
  const popBox = elById("popups");
  const popups = popBox ? (popBox.children || []).map((c: any) => elText(c)).filter(Boolean).slice(-3) : [];
  const countEl = elById("count");
  const hintEl = elById("hint");

  const resRows: ResultRow[] = [];
  const resTable = elById("res-table");
  const resultsOpen = isElVisible(resultsEl);
  if (resultsOpen && resTable) {
    for (const tr of qAll("tr", resTable)) {
      const cells = qAll("td,th", tr).map((c) => elText(c));
      if (cells.length > 0) {
        resRows.push({
          cells,
          highlight: tr.classList?.contains("me") || tr.classList?.contains("you") || tr.classList?.contains("player"),
        });
      }
    }
  }

  const dmgCols: [string, string, string, string, string] = [
    zoneCssColor("dz-front"),
    zoneCssColor("dz-left"),
    zoneCssColor("dz-right"),
    zoneCssColor("dz-body"),
    zoneCssColor("dz-rear"),
  ];

  return {
    screen,
    loadPct: load.pct,
    loadLabel: load.label,
    langs: readLangs(isElVisible(pauseEl) ? "langs2" : "langs"),
    muted,
    points: elText(elById("points")) || "0",
    carName: elText(elById("car-name")) || "Derby Muscle",
    carLock: elText(elById("car-lock")),
    carStats,
    arenas,
    startDisabled: !!elById("start")?.disabled,
    hpPct: hpFill?.style?.width ? parseCssPercent(hpFill.style.width) : 100,
    boostPct: boostFill?.style?.width ? parseCssPercent(boostFill.style.width) : 100,
    pts: elText(elById("pts")) || "0",
    clock: elText(elById("clock")) || "2:00",
    leftText: elText(elById("left")),
    countText: isElVisible(countEl) ? elText(countEl) : "",
    popups,
    hintText: isElVisible(hintEl) ? elText(hintEl) : "",
    dmgKey: dmgCols.join(","),
    dmgCols,
    paused: isElVisible(pauseEl),
    resultsOpen,
    resPlace: elText(elById("res-place")),
    resTitle: elText(elById("res-title")),
    resSub: elText(elById("res-sub")),
    resRows,
    resTotal: elText(elById("res-total")),
    resHasNext: isElVisible(elById("next")),
  };
}

const CLS_ICON = tw("w-[36px] h-[36px] rounded-[10px] bg-[#161922dd] border border-[#3a4052] flex items-center justify-center active:scale-95");
const CLS_ARENA_IDLE = tw("w-[218px] h-[54px] px-3 py-1.5 rounded-[10px] bg-[#161a24e4] border border-[#3a4256] flex flex-col justify-between active:scale-95");
const CLS_ARENA_ACT = tw("w-[218px] h-[54px] px-3 py-1.5 rounded-[10px] bg-[#f97316] border-2 border-[#fed7aa] flex flex-col justify-between");
const CLS_TOUCH_STEER = tw("w-[64px] h-[54px] rounded-[12px] bg-[#141720b8] border border-[#475569] flex items-center justify-center active:scale-95");
const CLS_TOUCH_PEDAL = tw("w-[66px] h-[52px] rounded-[12px] bg-[#141720b8] border border-[#475569] flex items-center justify-center active:scale-95");
const CLS_TOUCH_GAS = tw("w-[74px] h-[58px] rounded-[12px] bg-[#ea580cd8] border border-[#fdba74] flex items-center justify-center active:scale-95");

export function DerbyPanel(props: { onBack: () => void }) {
  const [snap, setSnap] = createSignal<DerbySnapshot>(readDerbyDom());
  const [radarTex, setRadarTex] = createSignal(-1);
  let lastSig = "";

  const carDmgTex = createMemo(() => getCarDamageTex(snap().dmgCols));

  onMount(() => {
    let radarTick = 0;
    const timer = setInterval(() => {
      const next = readDerbyDom();
      const sig = JSON.stringify([
        next.screen, Math.round(next.loadPct), next.loadLabel, next.muted,
        next.points, next.carName, next.carLock,
        next.carStats.map((s) => [s.label, Math.round(s.pct)]),
        next.arenas.map((a) => [a.title, a.rivals, a.active, a.locked]),
        next.startDisabled,
        Math.round(next.hpPct), Math.round(next.boostPct),
        next.pts, next.clock, next.leftText, next.countText, next.popups, next.hintText,
        next.dmgKey, next.paused, next.resultsOpen, next.resPlace, next.resTitle, next.resRows.length, next.resTotal,
      ]);
      if (sig !== lastSig) {
        lastSig = sig;
        setSnap(next);
      }

      // Live 2D radar minimap upload (~5 Hz, zero 60fps impact!)
      radarTick++;
      if (radarTick % 2 === 0 && next.screen === "hud" && !next.paused && !next.resultsOpen) {
        const radarCanvas = elById("radar");
        const ctx2d = radarCanvas?._ctx2d;
        if (radarCanvas && ctx2d && typeof ctx2d.flushToBytes === "function") {
          const rgba: Uint8Array | null = ctx2d.flushToBytes();
          if (rgba && rgba.byteLength === radarCanvas.width * radarCanvas.height * 4) {
            const prev = radarTex();
            const h = __pocket.uploadRgba(radarCanvas.width, radarCanvas.height, rgba, true);
            if (h >= 0) {
              setRadarTex(h);
              if (prev >= 0) __pocket.freeTexture(prev);
            }
          }
        }
      }
    }, 100);

    onCleanup(() => {
      clearInterval(timer);
      const prev = radarTex();
      if (prev >= 0) __pocket.freeTexture(prev);
    });
  });

  return (
    <view class="w-[960px] h-[540px] relative">
      {/* 1. LOADING SCREEN */}
      <Show when={snap().screen === "loading"}>
        <view class="absolute inset-0 bg-[#12141be8] flex flex-col items-center justify-center gap-4" hitPass={false}>
          <view class="flex flex-row items-center gap-2">
            <text class="text-2xl font-bold text-[#f8fafc]">Demolition Derby</text>
            <text class="text-2xl font-bold text-[#f97316]">Smash</text>
          </view>
          <view class="w-[280px] h-[10px] rounded-[6px] bg-[#262b38] overflow-hidden">
            <view class="h-[10px] rounded-[6px] bg-[#f97316]" style={{ widthPct: snap().loadPct }} />
          </view>
          <text class="text-sm text-[#cbd5e1]">{snap().loadLabel}</text>
        </view>
      </Show>

      {/* 2. TITLE SCREEN */}
      <Show when={snap().screen === "title"}>
        <view class="absolute inset-0 flex flex-col justify-between p-5">
          <view class="w-full flex flex-row items-center justify-between">
            <view class={CLS_ICON} onPress={props.onBack}>
              <text class="text-base font-bold text-[#f8fafc]">‹</text>
            </view>
            <view class="flex flex-row items-center gap-2">
              <For each={snap().langs}>
                {(l) => (
                  <view
                    class={l.active ? "h-[32px] px-2.5 rounded-[8px] bg-[#f97316] flex items-center justify-center" : "h-[32px] px-2.5 rounded-[8px] bg-[#161922dd] border border-[#3a4052] flex items-center justify-center active:scale-95"}
                    onPress={() => clickEl(l.el)}
                  >
                    <text class="text-xs font-bold text-white">{l.label}</text>
                  </view>
                )}
              </For>
              <view class={CLS_ICON} onPress={() => clickEl(elById("mute"))}>
                <SvgIcon name={snap().muted ? "muted" : "sound"} size={17} color="#f8fafc" />
              </view>
            </view>
          </view>

          <view class="w-full flex items-center justify-center">
            <view class="w-[460px] rounded-[16px] bg-[#12151ee6] border border-[#3b4254] p-6 flex flex-col items-center gap-3.5" hitPass={false}>
              <view class="flex flex-row items-center gap-2">
                <text class="text-2xl font-bold text-[#f8fafc]">Demolition Derby</text>
                <text class="text-2xl font-bold text-[#f97316]">Smash</text>
              </view>
              <text class="text-sm text-[#cbd5e1] text-center">Ram them, wreck them, be the last car running.</text>
              <view
                class="w-[180px] h-[48px] rounded-[12px] bg-[#f97316] border border-[#fed7aa] flex items-center justify-center active:scale-95"
                onPress={() => clickEl(elById("play"))}
              >
                <text class="text-lg font-bold text-[#101115]">Play</text>
              </view>
              <text class="text-xs text-[#94a3b8]">Gas: W / RT  ·  Steer: Stick  ·  Boost: Space / A</text>
            </view>
          </view>

          <view class="h-[24px]" />
        </view>
      </Show>

      {/* 3. GARAGE SCREEN (Center 3D Car Unobstructed, Stats on Right Flank, 2-Line Arena Cards!) */}
      <Show when={snap().screen === "garage"}>
        <view class="absolute inset-0 flex flex-col justify-between p-4">
          {/* Header */}
          <view class="w-full flex flex-row items-center justify-between">
            <view class="flex flex-row items-center gap-3">
              <view class={CLS_ICON} onPress={() => clickEl(elById("garage-back"))}>
                <text class="text-base font-bold text-white">‹</text>
              </view>
              <text class="text-xl font-bold text-white">Garage</text>
            </view>
            <view class="h-[36px] px-4 rounded-[10px] bg-[#161922e0] border border-[#3a4052] flex flex-row items-center gap-2">
              <SvgIcon name="trophy" size={15} color="#fbbf24" />
              <text class="text-xs text-[#94a3b8]">Points</text>
              <text class="text-base font-bold text-[#fbbf24]">{snap().points}</text>
            </view>
          </view>

          {/* Middle Flanks: Left Prev Arrow | Open 3D Car Stage | Right Car Info + Next Arrow */}
          <view class="w-full flex flex-row items-center justify-between px-1">
            <view
              class="w-[46px] h-[64px] rounded-[12px] bg-[#161922dd] border border-[#3f4659] flex items-center justify-center active:scale-95"
              onPress={() => clickEl(elById("car-prev"))}
            >
              <text class="text-2xl font-bold text-white">‹</text>
            </view>

            <view class="flex flex-row items-center gap-3">
              <view class="w-[244px] rounded-[12px] bg-[#121620e4] border border-[#3a4052] p-3.5 flex flex-col gap-2">
                <text class="text-lg font-bold text-[#f8fafc]">{snap().carName}</text>
                <For each={snap().carStats}>
                  {(st) => (
                    <view class="w-full flex flex-row items-center gap-2">
                      <text class="w-[72px] text-xs text-[#cbd5e1]">{st.label}</text>
                      <view class="flex-1 h-[8px] rounded-[4px] bg-[#262c3a] overflow-hidden">
                        <view class="h-[8px] rounded-[4px] bg-[#f97316]" style={{ widthPct: st.pct }} />
                      </view>
                    </view>
                  )}
                </For>
                <Show when={snap().carLock.length > 0}>
                  <view class="flex flex-row items-center gap-1.5 mt-0.5">
                    <SvgIcon name="lock" size={13} color="#fbbf24" />
                    <text class="text-xs font-bold text-[#fbbf24]">{snap().carLock}</text>
                  </view>
                </Show>
              </view>

              <view
                class="w-[46px] h-[64px] rounded-[12px] bg-[#161922dd] border border-[#3f4659] flex items-center justify-center active:scale-95"
                onPress={() => clickEl(elById("car-next"))}
              >
                <text class="text-2xl font-bold text-white">›</text>
              </view>
            </view>
          </view>

          {/* Bottom Shelf: Structured 2-Line Arena Cards + Big Start Button */}
          <view class="w-full flex flex-row items-end justify-between gap-3">
            <view class="flex flex-row items-center gap-2.5 flex-1">
              <For each={snap().arenas}>
                {(a) => (
                  <view
                    class={a.active ? CLS_ARENA_ACT : CLS_ARENA_IDLE}
                    style={a.locked ? { opacity: 0.58 } : undefined}
                    onPress={() => !a.locked && clickEl(a.el)}
                  >
                    <view class="w-full flex flex-row items-center justify-between gap-1">
                      <text class={a.active ? "text-xs font-bold text-[#101115]" : "text-xs font-bold text-[#f1f5f9]"}>
                        {a.title}
                      </text>
                      <Show when={a.locked}>
                        <SvgIcon name="lock" size={13} color="#fbbf24" />
                      </Show>
                    </view>
                    <view class="w-full flex flex-row items-center justify-between gap-1">
                      <text class={a.active ? "text-2xs font-bold text-[#431407]" : "text-2xs text-[#94a3b8]"}>
                        {a.rivals || "Arena"}
                      </text>
                      <Show when={a.lockHint.length > 0}>
                        <text class="text-2xs text-[#fbbf24]">{a.lockHint}</text>
                      </Show>
                    </view>
                  </view>
                )}
              </For>
            </view>

            <view
              class="w-[144px] h-[54px] rounded-[12px] bg-[#f97316] border-2 border-[#fed7aa] flex items-center justify-center shrink-0 active:scale-95"
              style={snap().startDisabled ? { opacity: 0.45 } : undefined}
              onPress={() => !snap().startDisabled && clickEl(elById("start"))}
            >
              <text class="text-lg font-bold text-[#101115]">Start</text>
            </view>
          </view>
        </view>
      </Show>

      {/* 4. IN-GAME HUD */}
      <Show when={snap().screen === "hud"}>
        {/* Top Row: Vector Car Damage + HP/Boost Dash | Clock & Alive | SDF-Rounded Radar + Pause */}
        <view class="absolute top-3 left-3 right-3 flex flex-row items-start justify-between">
          <view class="rounded-[12px] bg-[#131720dc] border border-[#374151] px-3 py-2 flex flex-row items-center gap-3">
            {/* Full Vector SVG Car Chassis Damage Silhouette */}
            <image class="w-[38px] h-[62px] shrink-0" src={carDmgTex()} />

            {/* HP & Boost Bars (Native Taffy widthPct!) + Points */}
            <view class="w-[168px] flex flex-col gap-1.5">
              <view class="w-full flex flex-row items-center gap-2">
                <text class="w-[38px] text-xs font-bold text-[#cbd5e1]">Car</text>
                <view class="flex-1 h-[9px] rounded-[4px] bg-[#262c3a] overflow-hidden">
                  <view
                    class="h-[9px] rounded-[4px] bg-[#22c55e]"
                    style={{
                      widthPct: snap().hpPct,
                      bg: snap().hpPct < 30 ? abgr(0xef4444) : snap().hpPct < 60 ? abgr(0xf59e0b) : abgr(0x22c55e),
                    }}
                  />
                </view>
              </view>
              <view class="w-full flex flex-row items-center gap-2">
                <text class="w-[38px] text-xs font-bold text-[#cbd5e1]">Boost</text>
                <view class="flex-1 h-[9px] rounded-[4px] bg-[#262c3a] overflow-hidden">
                  <view class="h-[9px] rounded-[4px] bg-[#38bdf8]" style={{ widthPct: snap().boostPct }} />
                </view>
              </view>
              <view class="w-full flex flex-row items-center justify-between">
                <text class="text-xs text-[#94a3b8]">Points</text>
                <text class="text-sm font-bold text-[#fbbf24]">{snap().pts}</text>
              </view>
            </view>
          </view>

          {/* Center Clock + Alive */}
          <view class="flex flex-col items-center gap-1">
            <view class="rounded-[10px] bg-[#131720dc] border border-[#374151] px-4 py-1 flex items-center justify-center">
              <text class="text-xl font-bold text-white">{snap().clock}</text>
            </view>
            <Show when={snap().leftText.length > 0}>
              <view class="rounded-[8px] bg-[#131720c4] px-2.5 py-0.5">
                <text class="text-xs font-bold text-[#e2e8f0]">{snap().leftText}</text>
              </view>
            </Show>
          </view>

          {/* Right: Rounded Live 2D Radar + Pause */}
          <view class="flex flex-row items-start gap-2">
            <Show when={radarTex() >= 0}>
              <view class="w-[94px] h-[94px] rounded-[14px] bg-[#0f172ad8] border-2 border-[#475569] p-[1px]">
                <image class="w-[90px] h-[90px] rounded-[12px]" src={radarTex()} />
              </view>
            </Show>
            <view class={CLS_ICON} onPress={() => clickEl(elById("pause-btn"))}>
              <SvgIcon name="pause" size={16} color="#f8fafc" filled={true} />
            </view>
          </view>
        </view>

        {/* Countdown & Popups */}
        <Show when={snap().countText.length > 0}>
          <view class="absolute top-[190px] left-[380px] w-[200px] flex items-center justify-center">
            <text class="text-5xl font-bold text-[#fbbf24] text-center">{snap().countText}</text>
          </view>
        </Show>

        <Show when={snap().popups.length > 0}>
          <view class="absolute top-[98px] left-[310px] w-[340px] flex flex-col items-center gap-1">
            <For each={snap().popups}>
              {(p) => (
                <view class="rounded-[8px] bg-[#141720d4] border border-[#f97316] px-3 py-1">
                  <text class="text-sm font-bold text-[#fed7aa] text-center">{p}</text>
                </view>
              )}
            </For>
          </view>
        </Show>

        {/* Bottom Touch Driving Pedals */}
        <Show when={!snap().paused && !snap().resultsOpen}>
          <view class="absolute bottom-3.5 left-4 flex flex-row items-center gap-2.5">
            <view
              class={CLS_TOUCH_STEER}
              onPressDown={() => dispatchGameKey("KeyA", true)}
              onPressUp={() => dispatchGameKey("KeyA", false)}
            >
              <text class="text-xl font-bold text-white">◀</text>
            </view>
            <view
              class={CLS_TOUCH_STEER}
              onPressDown={() => dispatchGameKey("KeyD", true)}
              onPressUp={() => dispatchGameKey("KeyD", false)}
            >
              <text class="text-xl font-bold text-white">▶</text>
            </view>
          </view>

          <view class="absolute bottom-3.5 right-4 flex flex-row items-end gap-2">
            <view
              class={CLS_TOUCH_PEDAL}
              onPressDown={() => dispatchGameKey("Space", true)}
              onPressUp={() => dispatchGameKey("Space", false)}
            >
              <text class="text-xs font-bold text-[#38bdf8]">Boost</text>
            </view>
            <view
              class={CLS_TOUCH_PEDAL}
              onPressDown={() => dispatchGameKey("KeyS", true)}
              onPressUp={() => dispatchGameKey("KeyS", false)}
            >
              <text class="text-xs font-bold text-[#fca5a5]">Brake</text>
            </view>
            <view
              class={CLS_TOUCH_GAS}
              onPressDown={() => dispatchGameKey("KeyW", true)}
              onPressUp={() => dispatchGameKey("KeyW", false)}
            >
              <text class="text-sm font-bold text-white">Gas</text>
            </view>
          </view>
        </Show>
      </Show>

      {/* 5. PAUSE MODAL */}
      <Show when={snap().paused}>
        <view class="absolute inset-0 bg-[#0b0e14cc] flex items-center justify-center" hitPass={false}>
          <view class="w-[320px] rounded-[14px] bg-[#161a24f5] border border-[#3e4659] p-5 flex flex-col items-center gap-2.5">
            <text class="text-xl font-bold text-white">Paused</text>
            <view class="w-full h-[42px] rounded-[10px] bg-[#f97316] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("resume"))}>
              <text class="text-base font-bold text-[#101115]">Resume</text>
            </view>
            <view class="w-full h-[38px] rounded-[10px] bg-[#262c3a] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("restart"))}>
              <text class="text-sm font-bold text-white">Restart</text>
            </view>
            <view class="w-full h-[38px] rounded-[10px] bg-[#262c3a] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("to-garage"))}>
              <text class="text-sm font-bold text-white">Garage</text>
            </view>
            <view class="w-full h-[36px] rounded-[10px] bg-[#1f2430] border border-[#3a4052] flex items-center justify-center active:scale-95" onPress={props.onBack}>
              <text class="text-xs font-bold text-[#cbd5e1]">Exit to Library</text>
            </view>
          </view>
        </view>
      </Show>

      {/* 6. RESULTS MODAL (Native ScrollView for Full Table!) */}
      <Show when={snap().resultsOpen}>
        <view class="absolute inset-0 bg-[#0b0e14d4] flex items-center justify-center" hitPass={false}>
          <view class="w-[460px] rounded-[16px] bg-[#161a24f8] border border-[#475569] p-5 flex flex-col items-center gap-2.5">
            <Show when={snap().resPlace.length > 0}>
              <text class="text-2xl font-bold text-[#fbbf24]">{snap().resPlace}</text>
            </Show>
            <text class="text-xl font-bold text-white">{snap().resTitle || "Match Finished"}</text>
            <Show when={snap().resSub.length > 0}>
              <text class="text-xs text-[#cbd5e1] text-center">{snap().resSub}</text>
            </Show>

            <Show when={snap().resRows.length > 0}>
              <ScrollView height={156}>
                <view class="w-full flex flex-col gap-1 pr-2">
                  <For each={snap().resRows}>
                    {(row) => (
                      <view class={row.highlight ? "w-full h-[26px] rounded-[6px] bg-[#f9731644] px-2.5 flex flex-row items-center justify-between" : "w-full h-[24px] rounded-[6px] bg-[#1e2330] px-2.5 flex flex-row items-center justify-between"}>
                        <text class="text-xs font-bold text-white">{row.cells.slice(0, 2).join("  ")}</text>
                        <text class="text-xs text-[#fde68a]">{row.cells.slice(2).join(" · ")}</text>
                      </view>
                    )}
                  </For>
                </view>
              </ScrollView>
            </Show>

            <Show when={snap().resTotal.length > 0}>
              <text class="text-sm font-bold text-[#fbbf24]">{snap().resTotal}</text>
            </Show>

            <view class="w-full flex flex-row items-center justify-center gap-2.5 mt-1">
              <Show when={snap().resHasNext}>
                <view class="flex-1 h-[40px] rounded-[10px] bg-[#f97316] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("next"))}>
                  <text class="text-sm font-bold text-[#101115]">Next Arena</text>
                </view>
              </Show>
              <view class="flex-1 h-[40px] rounded-[10px] bg-[#3b82f6] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("retry"))}>
                <text class="text-sm font-bold text-white">Retry</text>
              </view>
              <view class="flex-1 h-[40px] rounded-[10px] bg-[#262c3a] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("res-garage"))}>
                <text class="text-sm font-bold text-white">Garage</text>
              </view>
            </view>
          </view>
        </view>
      </Show>
    </view>
  );
}
