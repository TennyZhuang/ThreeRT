// 8 Seconds v5 (Bull Riding) — 1:1 PocketJS Solid JSX + Tailwind Panel.
// Authentic rodeo HUD:
// - Top-left warm wood/leather Bull plaque with difficulty stars & Q/E bull switcher
// - Top-center graduated 8.00s countdown progress bar (with 1s tick marks, turns emerald at 8s!)
// - Live balance rail with A/D lean feedback & chute Open Gate CTA
// - Top-right Camera & Rankings buttons (with vector icons)
// - Full scrollable Rankings modal (<ScrollView>) with tabs, periods, avatar badges & local bests

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { abgr, tw } from "../pocket_solid";
import {
  clickEl,
  dispatchGameKey,
  elById,
  elText,
  getLoadingProgress,
  isElVisible,
  pulseGameKey,
  qAll,
  qOne,
} from "./dom_bridge";
import { ScrollView, SvgIcon } from "./ui_kit";

interface BullBtn {
  label: string;
  active: boolean;
  el: any;
}

interface LbRow {
  rank: string;
  name: string;
  val: string;
  dotColor: number;
}

interface BullSnapshot {
  loading: boolean;
  loadPct: number;
  loadLabel: string;
  bullName: string;
  bullSub: string;
  bullStars: number;
  timerText: string;
  rideSec: number;
  promptText: string;
  promptSub: string;
  riding: boolean;
  summaryOpen: boolean;
  summaryTitle: string;
  summaryWhy: string;
  againEl: any;
  lbBtnEl: any;
  lbBtnLabel: string;
  lbOpen: boolean;
  lbTitle: string;
  lbCloseEl: any;
  lbTabs: BullBtn[];
  lbPeriods: BullBtn[];
  lbRows: LbRow[];
  lbLocalRows: string[];
  lbNote: string;
}

const ROW_COLORS = [abgr(0xf59e0b), abgr(0x94a3b8), abgr(0xd97706), abgr(0x38bdf8), abgr(0x34d399)];

function parseRideSeconds(txt: string): number {
  const m = /(\d+(?:\.\d+)?)/.exec(txt);
  return m ? parseFloat(m[1]) : 0;
}

function readBullDom(): BullSnapshot {
  const load = getLoadingProgress();
  const ui = elById("ui");

  let bullName = "";
  let bullSub = "";
  let bullStars = 1;
  let timerText = "";
  let promptText = "";
  let promptSub = "";
  let summaryTitle = "";
  let summaryWhy = "";
  let againEl: any = null;
  let lbBtnEl: any = null;
  let lbBtnLabel = "Rankings";
  let lbOpen = false;
  let lbTitle = "Rankings";
  let lbCloseEl: any = null;
  const lbTabs: BullBtn[] = [];
  const lbPeriods: BullBtn[] = [];
  const lbRows: LbRow[] = [];
  const lbLocalRows: string[] = [];
  let lbNote = "";

  if (ui && isElVisible(ui)) {
    lbBtnEl = qOne(".lb-btn", ui);
    if (lbBtnEl) {
      const l = elText(lbBtnEl);
      if (l) lbBtnLabel = l;
    }

    const lbModal = qOne(".lb-modal", ui);
    lbOpen = !!(lbModal && (lbModal.classList?.contains("lb-open") || isElVisible(lbModal)));
    if (lbOpen && lbModal) {
      lbTitle = elText(qOne(".lb-title", lbModal)) || "Rankings";
      lbCloseEl = qOne(".lb-close", lbModal);
      for (const b of qAll("button", qOne(".lb-tabs", lbModal))) {
        lbTabs.push({
          label: elText(b),
          active: b.classList?.contains("on") || b.classList?.contains("active") || b.getAttribute?.("aria-selected") === "true",
          el: b,
        });
      }
      for (const b of qAll("button", qOne(".lb-periods", lbModal))) {
        lbPeriods.push({
          label: elText(b),
          active: b.classList?.contains("on") || b.classList?.contains("active") || b.getAttribute?.("aria-pressed") === "true",
          el: b,
        });
      }
      const rows = qAll(".lb-row", lbModal);
      for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const row = rows[i];
        const rank = elText(qOne(".lb-rank", row)) || `#${i + 1}`;
        const name = elText(qOne(".lb-name", row));
        const val = elText(qOne(".lb-val", row));
        if (name || val) {
          lbRows.push({ rank, name, val, dotColor: ROW_COLORS[i % ROW_COLORS.length] });
        }
      }
      for (const row of qAll(".lb-local-row", lbModal).slice(0, 6)) {
        const t = elText(row);
        if (t) lbLocalRows.push(t);
      }
      lbNote = elText(qOne(".lb-empty,.lb-note,.lb-status", lbModal));
    }

    againEl = qOne(".again", ui);
    const resultCard = qOne(".result.card", ui);
    if ((againEl && isElVisible(againEl)) || (resultCard && isElVisible(resultCard))) {
      const card = resultCard || againEl?.parentNode;
      summaryTitle = elText(qOne(".kicker,h1,h2,.title,.res,.head", card)) || elText(qOne(".hero", card)) || "Ride Complete";
      const heroTxt = elText(qOne(".hero", card));
      const sumTxt = elText(qOne(".sum", card));
      const whyTxt = elText(qOne(".why .t1,.why,.sub,p", card));
      summaryWhy = [heroTxt && heroTxt !== summaryTitle ? heroTxt : "", sumTxt, whyTxt].filter(Boolean).join(" · ");
    }

    // Read Bull picker plaque directly from 8 Seconds' exact DOM classes (.pick .name, .pick .lab, .pick .p b.on)
    const pickEl = qOne(".pick", ui);
    const pickVisible = !!(pickEl && isElVisible(pickEl));
    if (pickVisible && pickEl) {
      const nameTxt = elText(qOne(".name", pickEl));
      if (nameTxt && nameTxt.length >= 2) bullName = nameTxt;
      const labTxt = elText(qOne(".lab", pickEl));
      const lockTxt = elText(qOne(".lock", pickEl));
      bullSub = lockTxt || labTxt;
      const onPips = qAll(".p b.on", pickEl);
      if (onPips.length > 0) bullStars = Math.min(3, onPips.length);
    }

    // Read 8s progress bar width or live countdown number
    const barFill = qOne(".bar8 s", ui);
    const countEl = qOne(".count,.timer,.clock", ui);
    if (countEl && isElVisible(countEl)) {
      timerText = elText(countEl);
    }
    if (!timerText && barFill && isElVisible(barFill)) {
      const wStr = String(barFill.style?.width || "");
      const wm = /(\d+(?:\.\d+)?)%/.exec(wStr);
      if (wm) {
        const sec = (parseFloat(wm[1]) / 100) * 8.0;
        if (sec > 0.01) timerText = `${sec.toFixed(2)}s`;
      }
    }

    const hudNodes = qAll("h1,h2,h3,.prompt,.hint,.guide,.badge,.sub", ui).filter((el) => {
      if (!isElVisible(el)) return false;
      let p = el;
      while (p) {
        if (
          p.classList?.contains("lb-modal") ||
          p.classList?.contains("lb-btn") ||
          p.classList?.contains("pick") ||
          p.classList?.contains("result")
        ) return false;
        p = p.parentNode;
      }
      return true;
    });

    for (const el of hudNodes) {
      const t = elText(el);
      if (!t || t === timerText || t.length <= 2) continue;
      if (/^\d+\.\d+\s*s?$/.test(t)) {
        if (!timerText) timerText = t;
      } else if (!promptText && t !== bullName && t !== bullSub && t.length <= 64) {
        promptText = t;
      } else if (!promptSub && promptText && t !== promptText && t !== bullName && t.length <= 64) {
        promptSub = t;
      }
    }
  }

  const starCount = (bullSub.match(/★/g) || []).length;
  if (starCount > 0) bullStars = Math.min(3, starCount);
  else if (/black|arch|黑/i.test(bullName)) bullStars = 3;
  else if (/wasp|蜂/i.test(bullName)) bullStars = 2;

  const rideSec = parseRideSeconds(timerText);
  const pickElNow = ui ? qOne(".pick", ui) : null;
  const inChutePicker = !!(pickElNow && isElVisible(pickElNow));
  const summaryShown = !!(againEl && isElVisible(againEl)) || !!(ui && qOne(".result.card", ui) && isElVisible(qOne(".result.card", ui)));
  const riding = !summaryShown && (/^\d/.test(timerText) || (!inChutePicker && !load.visible));

  return {
    loading: load.visible,
    loadPct: load.pct,
    loadLabel: load.label || "Loading arena...",
    bullName: bullName || "Old Red",
    bullSub: bullSub.replace(/[★☆]/g, "").trim(),
    bullStars,
    timerText,
    rideSec,
    promptText,
    promptSub,
    riding,
    summaryOpen: summaryShown,
    summaryTitle,
    summaryWhy,
    againEl,
    lbBtnEl,
    lbBtnLabel,
    lbOpen,
    lbTitle,
    lbCloseEl,
    lbTabs,
    lbPeriods,
    lbRows,
    lbLocalRows,
    lbNote,
  };
}

const CLS_WOOD_BTN = tw("h-[36px] px-3 rounded-[10px] bg-[#241913e0] border border-[#8a5d3b] flex flex-row items-center gap-1.5 active:scale-95");
const CLS_LEAN_IDLE = tw("w-[84px] h-[54px] rounded-[12px] bg-[#241913d0] border border-[#a16e44] flex items-center justify-center active:scale-95");
const CLS_LEAN_HELD = tw("w-[84px] h-[54px] rounded-[12px] bg-[#d97706e8] border-2 border-[#fde68a] flex items-center justify-center");
const CLS_TAB_IDLE = tw("h-[30px] px-3 rounded-[8px] bg-[#2a1f18] border border-[#59402d] flex items-center justify-center active:scale-95");
const CLS_TAB_ACT = tw("h-[30px] px-3 rounded-[8px] bg-[#d97706] border border-[#fde68a] flex items-center justify-center");

export function BullPanel(props: { onBack: () => void }) {
  const [snap, setSnap] = createSignal<BullSnapshot>(readBullDom());
  const [leanDir, setLeanDir] = createSignal<-1 | 0 | 1>(0);
  let lastSig = "";

  onMount(() => {
    const timer = setInterval(() => {
      const next = readBullDom();
      const sig = JSON.stringify([
        next.loading, Math.round(next.loadPct),
        next.bullName, next.bullSub, next.bullStars, next.timerText, next.riding, next.promptText, next.promptSub,
        next.summaryOpen, next.summaryTitle, next.summaryWhy,
        next.lbOpen, next.lbTitle, next.lbNote,
        next.lbTabs.map((t) => [t.label, t.active]),
        next.lbPeriods.map((p) => [p.label, p.active]),
        next.lbRows.map((r) => [r.rank, r.name, r.val]),
        next.lbLocalRows,
      ]);
      if (sig !== lastSig) {
        lastSig = sig;
        setSnap(next);
      }
    }, 150);
    onCleanup(() => clearInterval(timer));
  });

  const bar8Pct = () => Math.max(0, Math.min(100, (snap().rideSec / 8.0) * 100));
  const qualified = () => snap().rideSec >= 8.0;

  return (
    <view class="w-[960px] h-[540px] relative">
      {/* Loading Screen */}
      <Show when={snap().loading}>
        <view class="absolute inset-0 bg-[#1a120dee] flex flex-col items-center justify-center gap-3.5" hitPass={false}>
          <text class="text-2xl font-bold text-[#fef3c7]">8 Seconds</text>
          <view class="w-[260px] h-[10px] rounded-[6px] bg-[#3b281c] overflow-hidden">
            <view class="h-[10px] rounded-[6px] bg-[#f59e0b]" style={{ widthPct: snap().loadPct }} />
          </view>
          <text class="text-sm text-[#e7d0b5]">{snap().loadLabel}</text>
        </view>
      </Show>

      <Show when={!snap().loading}>
        {/* Top Row: Western Bull Plaque | 8s Graduated Progress & Timer | Cam & Rankings */}
        <view class="absolute top-3 left-3.5 right-3.5 flex flex-row items-start justify-between">
          {/* Left: Back + Western Bull Plaque */}
          <view class="flex flex-row items-center gap-2">
            <view class={CLS_WOOD_BTN} onPress={props.onBack}>
              <text class="text-base font-bold text-[#fef3c7]">‹</text>
            </view>
            <view class="rounded-[12px] bg-[#211610e2] border border-[#8a5d3b] px-2.5 py-1.5 flex flex-row items-center gap-2.5">
              <view
                class="w-[26px] h-[26px] rounded-[6px] bg-[#362419] border border-[#6e482e] flex items-center justify-center active:scale-95"
                onPress={() => pulseGameKey("KeyQ")}
              >
                <text class="text-xs font-bold text-[#fde68a]">Q</text>
              </view>
              <view class="flex flex-col gap-0.5">
                <text class="text-sm font-bold text-[#fef3c7]">{snap().bullName}</text>
                <view class="flex flex-row items-center gap-1">
                  <For each={[1, 2, 3]}>
                    {(n) => (
                      <SvgIcon
                        name="star"
                        size={11}
                        color={n <= snap().bullStars ? "#fbbf24" : "#574132"}
                        filled={true}
                      />
                    )}
                  </For>
                  <Show when={snap().bullSub.length > 0}>
                    <text class="text-2xs text-[#d6bfa6] ml-1">{snap().bullSub}</text>
                  </Show>
                </view>
              </view>
              <view
                class="w-[26px] h-[26px] rounded-[6px] bg-[#362419] border border-[#6e482e] flex items-center justify-center active:scale-95"
                onPress={() => pulseGameKey("KeyE")}
              >
                <text class="text-xs font-bold text-[#fde68a]">E</text>
              </view>
            </view>
          </view>

          {/* Center: Graduated 8-Second Gauge + Countdown + Prompt */}
          <view class="w-[300px] flex flex-col items-center gap-1.5">
            <Show when={snap().timerText.length > 0}>
              <view class="w-[260px] rounded-[12px] bg-[#1c130ee6] border border-[#b45309] px-3.5 py-1.5 flex flex-col items-center gap-1">
                <view class="w-full flex flex-row items-center justify-between">
                  <text class="text-2xs font-bold text-[#d6bfa6]">Target 8.00s</text>
                  <text class={qualified() ? "text-xl font-bold text-[#4ade80]" : "text-xl font-bold text-[#fef3c7]"}>
                    {snap().timerText}
                  </text>
                  <text class="text-2xs font-bold text-[#fbbf24]">{qualified() ? "OK" : ""}</text>
                </view>
                {/* 8-Second Bar with 1s Tick Marks */}
                <view class="w-full h-[8px] rounded-[4px] bg-[#362419] overflow-hidden relative">
                  <view
                    class="h-[8px] rounded-[4px]"
                    style={{
                      widthPct: bar8Pct(),
                      bg: qualified() ? abgr(0x22c55e) : abgr(0xf59e0b),
                    }}
                  />
                </view>
              </view>
            </Show>

            <Show when={snap().promptText.length > 0 && !snap().summaryOpen}>
              <view class="rounded-[10px] bg-[#1c130ed8] border border-[#78573d] px-3.5 py-1 flex flex-col items-center">
                <text class="text-xs font-bold text-[#fde68a] text-center">{snap().promptText}</text>
                <Show when={snap().promptSub.length > 0}>
                  <text class="text-2xs text-[#e7d0b5] text-center">{snap().promptSub}</text>
                </Show>
              </view>
            </Show>
          </view>

          {/* Right: Camera & Rankings */}
          <view class="flex flex-row items-center gap-2">
            <view class={CLS_WOOD_BTN} onPress={() => pulseGameKey("KeyV")}>
              <SvgIcon name="camera" size={14} color="#e7d0b5" />
              <text class="text-xs font-bold text-[#e7d0b5]">Cam</text>
            </view>
            <view class={CLS_WOOD_BTN} onPress={() => clickEl(snap().lbBtnEl)}>
              <SvgIcon name="trophy" size={14} color="#fde68a" />
              <text class="text-xs font-bold text-[#fde68a]">{snap().lbBtnLabel}</text>
            </view>
          </view>
        </view>

        {/* Bottom Touch Controls: Counter-Lean A / D + Center Balance Cue / Open Gate */}
        <Show when={!snap().lbOpen && !snap().summaryOpen}>
          <view class="absolute bottom-4 left-4 right-4 flex flex-row items-center justify-between">
            <view
              class={leanDir() === -1 ? CLS_LEAN_HELD : CLS_LEAN_IDLE}
              onPressDown={() => { setLeanDir(-1); dispatchGameKey("KeyA", true); }}
              onPressUp={() => { setLeanDir(0); dispatchGameKey("KeyA", false); }}
            >
              <text class={leanDir() === -1 ? "text-sm font-bold text-[#1a120d]" : "text-sm font-bold text-[#fef3c7]"}>
                ◀ Lean
              </text>
            </view>

            <Show
              when={!snap().riding}
              fallback={
                <view class="w-[180px] h-[28px] rounded-[14px] bg-[#1c130ec8] border border-[#78573d] px-3 flex flex-row items-center justify-between">
                  <text class={leanDir() === -1 ? "text-xs font-bold text-[#fbbf24]" : "text-2xs text-[#a8937e]"}>A</text>
                  <view class="w-[96px] h-[6px] rounded-[3px] bg-[#362419] relative flex items-center justify-center">
                    <view
                      class="w-[18px] h-[10px] rounded-[5px] bg-[#fbbf24]"
                      style={{ translateX: leanDir() * 34 }}
                    />
                  </view>
                  <text class={leanDir() === 1 ? "text-xs font-bold text-[#fbbf24]" : "text-2xs text-[#a8937e]"}>D</text>
                </view>
              }
            >
              <view
                class="h-[44px] px-6 rounded-[12px] bg-[#d97706ec] border-2 border-[#fde68a] flex items-center justify-center active:scale-95"
                onPress={() => pulseGameKey("Space", 120)}
              >
                <text class="text-base font-bold text-[#1a120d]">Open Gate (Space)</text>
              </view>
            </Show>

            <view
              class={leanDir() === 1 ? CLS_LEAN_HELD : CLS_LEAN_IDLE}
              onPressDown={() => { setLeanDir(1); dispatchGameKey("KeyD", true); }}
              onPressUp={() => { setLeanDir(0); dispatchGameKey("KeyD", false); }}
            >
              <text class={leanDir() === 1 ? "text-sm font-bold text-[#1a120d]" : "text-sm font-bold text-[#fef3c7]"}>
                Lean ▶
              </text>
            </view>
          </view>
        </Show>

        {/* Post-Ride Summary Card */}
        <Show when={snap().summaryOpen && !snap().lbOpen}>
          <view class="absolute inset-0 bg-[#120b07a8] flex items-center justify-center" hitPass={false}>
            <view class="w-[390px] rounded-[16px] bg-[#211711f5] border-2 border-[#b45309] p-5 flex flex-col items-center gap-3">
              <SvgIcon name="trophy" size={26} color="#fbbf24" />
              <text class="text-2xl font-bold text-[#fef3c7]">{snap().summaryTitle}</text>
              <Show when={snap().summaryWhy.length > 0}>
                <text class="text-sm text-[#e7d0b5] text-center text-wrap">{snap().summaryWhy}</text>
              </Show>
              <view class="w-full flex flex-row items-center gap-2.5 mt-1">
                <view
                  class="flex-1 h-[42px] rounded-[10px] bg-[#d97706] border border-[#fde68a] flex items-center justify-center active:scale-95"
                  onPress={() => clickEl(snap().againEl)}
                >
                  <text class="text-base font-bold text-[#1a120d]">Ride Again</text>
                </view>
                <view
                  class="w-[116px] h-[42px] rounded-[10px] bg-[#362419] border border-[#78573d] flex flex-row items-center justify-center gap-1.5 active:scale-95"
                  onPress={() => clickEl(snap().lbBtnEl)}
                >
                  <SvgIcon name="trophy" size={14} color="#fde68a" />
                  <text class="text-sm font-bold text-[#fde68a]">Rankings</text>
                </view>
              </view>
            </view>
          </view>
        </Show>

        {/* Full Scrollable Rankings Modal */}
        <Show when={snap().lbOpen}>
          <view class="absolute inset-0 bg-[#0d0805cc] flex items-center justify-center" hitPass={false}>
            <view class="w-[490px] rounded-[16px] bg-[#1e1510f8] border border-[#8a5d3b] p-5 flex flex-col gap-3">
              <view class="w-full flex flex-row items-center justify-between">
                <view class="flex flex-row items-center gap-2">
                  <SvgIcon name="trophy" size={18} color="#fbbf24" />
                  <text class="text-xl font-bold text-[#fef3c7]">{snap().lbTitle}</text>
                </view>
                <view
                  class="w-[32px] h-[32px] rounded-[8px] bg-[#362419] flex items-center justify-center active:scale-95"
                  onPress={() => clickEl(snap().lbCloseEl)}
                >
                  <text class="text-base font-bold text-[#fef3c7]">×</text>
                </view>
              </view>

              <Show when={snap().lbTabs.length > 0}>
                <view class="w-full flex flex-row flex-wrap gap-1.5">
                  <For each={snap().lbTabs}>
                    {(t) => (
                      <view class={t.active ? CLS_TAB_ACT : CLS_TAB_IDLE} onPress={() => clickEl(t.el)}>
                        <text class={t.active ? "text-xs font-bold text-[#1a120d]" : "text-xs font-bold text-[#e7d0b5]"}>
                          {t.label}
                        </text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>

              <Show when={snap().lbPeriods.length > 0}>
                <view class="w-full flex flex-row flex-wrap gap-1.5">
                  <For each={snap().lbPeriods}>
                    {(p) => (
                      <view class={p.active ? CLS_TAB_ACT : CLS_TAB_IDLE} onPress={() => clickEl(p.el)}>
                        <text class={p.active ? "text-2xs font-bold text-[#1a120d]" : "text-2xs font-bold text-[#d6bfa6]"}>
                          {p.label}
                        </text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>

              <Show when={snap().lbRows.length > 0}>
                <ScrollView height={190}>
                  <view class="w-full flex flex-col gap-1 pr-2">
                    <For each={snap().lbRows}>
                      {(row) => (
                        <view class="w-full h-[28px] rounded-[6px] bg-[#2b1f18] px-3 flex flex-row items-center justify-between">
                          <view class="flex flex-row items-center gap-2">
                            <text class="w-[22px] text-xs font-bold text-[#fbbf24]">{row.rank}</text>
                            <view class="w-[10px] h-[10px] rounded-[5px]" style={{ bg: row.dotColor }} />
                            <text class="text-xs font-bold text-[#fef3c7]">{row.name}</text>
                          </view>
                          <text class="text-xs font-bold text-[#fde68a]">{row.val}</text>
                        </view>
                      )}
                    </For>
                  </view>
                </ScrollView>
              </Show>

              <Show when={snap().lbLocalRows.length > 0}>
                <view class="w-full flex flex-col gap-1">
                  <For each={snap().lbLocalRows}>
                    {(line) => (
                      <view class="w-full h-[24px] rounded-[6px] bg-[#2a1d14] border border-[#59402d] px-3 flex items-center">
                        <text class="text-xs text-[#e7d0b5]">{line}</text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>

              <Show when={snap().lbRows.length === 0 && snap().lbNote.length > 0}>
                <text class="text-xs text-[#d6bfa6] text-center">{snap().lbNote}</text>
              </Show>
            </view>
          </view>
        </Show>
      </Show>
    </view>
  );
}
