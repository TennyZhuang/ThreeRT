// ENT Neck Dissection v1 — 1:1 PocketJS Solid JSX + Tailwind Panel.
// Upgraded with:
// - Native <ScrollView> inside collapsible "Layers & Tools" drawer (handles all 10+ anatomy layers smoothly!)
// - Quick anatomy category filter chips (All / Vessels / Nerves / Muscles)
// - Interactive checkboxes + draggable opacity sliders with live % fill (Taffy widthPct)
// - Real 3D projected anatomical callout tags + <LeaderLine> vectors read from ENT's live DOM annotations!
// - Top-right surgical camera preset bar + bottom dissection step bar

import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { abgr, tw } from "../pocket_solid";
import {
  clickEl,
  elById,
  elText,
  getLoadingProgress,
  getRangeNorm,
  isElVisible,
  pulseGameKey,
  qAll,
  qOne,
  setRangeEl,
  toggleCheckboxEl,
} from "./dom_bridge";
import { LeaderLine, ScrollView, SvgIcon } from "./ui_kit";

interface EntLayerItem {
  label: string;
  checked: boolean;
  opacity: number;
  color: number;
  cbEl: any;
  rangeEl: any;
}

interface EntBtn {
  label: string;
  active: boolean;
  el: any;
}

interface CalloutTag {
  label: string;
  x: number;
  y: number;
  lx?: number;
  ly?: number;
}

interface EntSnapshot {
  loading: boolean;
  loadPct: number;
  loadLabel: string;
  layers: EntLayerItem[];
  modeBtns: EntBtn[];
  camBtns: EntBtn[];
  extraToggles: Array<{ label: string; checked: boolean; el: any }>;
  stepTitle: string;
  stepDesc: string;
  prevBtn: any;
  nextBtn: any;
  hoverLabel: string;
  callouts: CalloutTag[];
}

const LAYER_COLORS: Array<[RegExp, number]> = [
  [/skin|皮肤/i, abgr(0xe6b89c)],
  [/fascia|筋膜/i, abgr(0xd4d4d8)],
  [/muscle|肌/i, abgr(0xc85a53)],
  [/gland|腺/i, abgr(0xe8b959)],
  [/lymph|淋巴/i, abgr(0x60c689)],
  [/vein|静脉/i, abgr(0x3b82f6)],
  [/arter|动脉/i, abgr(0xef4444)],
  [/nerve|神经/i, abgr(0xfacc15)],
  [/bone|cartilage|骨|软骨/i, abgr(0xe5e7eb)],
  [/vessel|血管/i, abgr(0xf87171)],
];

function colorForLayer(name: string): number {
  for (const [re, col] of LAYER_COLORS) {
    if (re.test(name)) return col;
  }
  return abgr(0x38bdf8);
}

function parsePx(val: any): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const s = String(val || "").trim();
  const m = /^(-?\d+(?:\.\d+)?)px$/i.exec(s);
  return m ? parseFloat(m[1]) : null;
}

function parseTranslateXY(tr: string): [number, number] | null {
  const m = /translate(?:3d)?\(\s*(-?\d+(?:\.\d+)?)px\s*,\s*(-?\d+(?:\.\d+)?)px/i.exec(tr || "");
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

function readEntDom(): EntSnapshot {
  const load = getLoadingProgress();
  const ui = elById("ui");
  const layers: EntLayerItem[] = [];
  const modeBtns: EntBtn[] = [];
  const camBtns: EntBtn[] = [];
  const extraToggles: Array<{ label: string; checked: boolean; el: any }> = [];
  const callouts: CalloutTag[] = [];
  let prevBtn: any = null;
  let nextBtn: any = null;
  let stepTitle = "";
  let stepDesc = "";
  let hoverLabel = "";

  if (ui && isElVisible(ui)) {
    const inputs = qAll("input", ui);
    for (const inp of inputs) {
      const ty = String(inp.type || inp.getAttribute?.("type") || "").toLowerCase();
      if (ty !== "checkbox") continue;
      const parent = inp.parentNode;
      const grand = parent?.parentNode;
      const row = grand && qAll("input", grand).length <= 3 ? grand : parent;
      const range = row ? qAll("input", row).find((x: any) => String(x.type || "").toLowerCase() === "range") : null;
      let label = elText(parent) || elText(row);
      label = label.replace(/\d+%/g, "").trim();
      if (!label) label = String(inp.getAttribute?.("aria-label") || "Layer");

      if (range) {
        layers.push({
          label,
          checked: !!inp.checked,
          opacity: getRangeNorm(range),
          color: colorForLayer(label),
          cbEl: inp,
          rangeEl: range,
        });
      } else {
        extraToggles.push({
          label,
          checked: !!inp.checked,
          el: inp,
        });
      }
    }

    const btns = qAll("button", ui).filter((b) => isElVisible(b));
    for (const b of btns) {
      const lbl = elText(b);
      if (!lbl) continue;
      const active =
        b.classList?.contains("on") ||
        b.classList?.contains("active") ||
        b.classList?.contains("cur") ||
        b.getAttribute?.("aria-pressed") === "true";

      if (/^(prev|previous|‹|←|上一步)/i.test(lbl)) {
        if (!prevBtn) prevBtn = b;
      } else if (/^(next|›|→|下一步)/i.test(lbl)) {
        if (!nextBtn) nextBtn = b;
      } else if (/realistic|atlas|colour|color|hand-model|highlight|label|真实|图谱|标签|高亮/i.test(lbl)) {
        modeBtns.push({ label: lbl, active, el: b });
      } else if (/surgeon|front|left|right|back|reset|view|orbit|术者|正面|侧面|复位/i.test(lbl)) {
        camBtns.push({ label: lbl, active, el: b });
      } else if (lbl.length >= 2 && lbl.length <= 20 && camBtns.length < 5 && !/layers|tools|close|×|hide|show/i.test(lbl)) {
        camBtns.push({ label: lbl, active, el: b });
      }
    }

    const headings = qAll("h1,h2,h3,h4,.step-title,.title", ui).map((el) => elText(el)).filter((s) => s.length >= 3 && s.length <= 80);
    if (headings.length > 0) stepTitle = headings[headings.length - 1];
    const paras = qAll("p,.desc,.note,.step-desc", ui).map((el) => elText(el)).filter((s) => s.length >= 8 && s.length <= 200);
    if (paras.length > 0) stepDesc = paras[paras.length - 1];

    const tip = qOne(".tip,.tooltip,.hover,.picked,.inspect", ui);
    if (tip && isElVisible(tip)) hoverLabel = elText(tip);

    // Discover 3D-projected anatomical callout tags (ENT creates absolute-positioned span + line divs!)
    for (const sp of qAll("span", ui)) {
      if (!isElVisible(sp) || callouts.length >= 8) continue;
      if (sp.style?.position !== "absolute") continue;
      const txt = elText(sp);
      if (!txt || txt.length > 40) continue;
      const tr = parseTranslateXY(sp.style?.transform || "");
      const x = tr ? tr[0] : parsePx(sp.style?.left);
      const y = tr ? tr[1] : parsePx(sp.style?.top);
      if (x !== null && y !== null && x >= 245 && x <= 900 && y >= 40 && y <= 470) {
        // Check sibling dot/line inside same container if present
        const parent = sp.parentNode;
        const sibDot = parent?.children?.find?.((c: any) => c !== sp && c.style?.borderRadius === "50%");
        const dtr = sibDot ? parseTranslateXY(sibDot.style?.transform || "") : null;
        const lx = dtr ? dtr[0] : (sibDot ? parsePx(sibDot.style?.left) ?? undefined : undefined);
        const ly = dtr ? dtr[1] : (sibDot ? parsePx(sibDot.style?.top) ?? undefined : undefined);
        callouts.push({ label: txt, x, y, lx, ly });
      }
    }
  }

  return {
    loading: load.visible,
    loadPct: load.pct,
    loadLabel: load.label || "Loading anatomy...",
    layers,
    modeBtns: modeBtns.slice(0, 4),
    camBtns: camBtns.slice(0, 5),
    extraToggles: extraToggles.slice(0, 4),
    stepTitle,
    stepDesc,
    prevBtn,
    nextBtn,
    hoverLabel,
    callouts,
  };
}

const FILTER_TABS = ["All", "Vessels", "Nerves", "Tissue"] as const;
type FilterTab = typeof FILTER_TABS[number];

const CLS_CAM_IDLE = tw("h-[30px] px-2.5 rounded-[8px] bg-[#0e1520dc] border border-[#334155] flex items-center justify-center active:scale-95");
const CLS_CAM_ACT = tw("h-[30px] px-2.5 rounded-[8px] bg-[#0d9488] border border-[#5eead4] flex items-center justify-center");
const CLS_MODE_IDLE = tw("h-[26px] px-2.5 rounded-[7px] bg-[#16202e] border border-[#334155] flex items-center justify-center active:scale-95");
const CLS_MODE_ACT = tw("h-[26px] px-2.5 rounded-[7px] bg-[#0d9488] border border-[#5eead4] flex items-center justify-center");
const CLS_FILT_IDLE = tw("h-[22px] px-2 rounded-[6px] bg-[#16202e] flex items-center justify-center active:scale-95");
const CLS_FILT_ACT = tw("h-[22px] px-2 rounded-[6px] bg-[#0d9488] flex items-center justify-center");
const CLS_CB_OFF = tw("w-[16px] h-[16px] rounded-[4px] bg-[#1e293b] border border-[#64748b] flex items-center justify-center shrink-0");
const CLS_CB_ON = tw("w-[16px] h-[16px] rounded-[4px] bg-[#14b8a6] border border-[#99f6e4] flex items-center justify-center shrink-0");

export function EntPanel(props: { onBack: () => void }) {
  const [snap, setSnap] = createSignal<EntSnapshot>(readEntDom());
  const [drawerOpen, setDrawerOpen] = createSignal(true);
  const [filterTab, setFilterTab] = createSignal<FilterTab>("All");
  let lastSig = "";

  function refreshNow() {
    const next = readEntDom();
    const sig = JSON.stringify([
      next.loading, Math.round(next.loadPct),
      next.layers.map((l) => [l.label, l.checked, Math.round(l.opacity * 20)]),
      next.modeBtns.map((b) => [b.label, b.active]),
      next.camBtns.map((b) => [b.label, b.active]),
      next.extraToggles.map((t) => [t.label, t.checked]),
      next.stepTitle, next.stepDesc, next.hoverLabel,
      next.callouts.map((c) => [c.label, Math.round(c.x), Math.round(c.y)]),
    ]);
    if (sig !== lastSig) {
      lastSig = sig;
      setSnap(next);
    }
  }

  onMount(() => {
    const timer = setInterval(refreshNow, 320);
    onCleanup(() => clearInterval(timer));
  });

  const filteredLayers = createMemo(() => {
    const tab = filterTab();
    const all = snap().layers;
    if (tab === "All") return all;
    if (tab === "Vessels") return all.filter((l) => /vein|arter|vessel|lymph|静脉|动脉|血管|淋巴/i.test(l.label));
    if (tab === "Nerves") return all.filter((l) => /nerve|神经/i.test(l.label));
    return all.filter((l) => /skin|fascia|muscle|gland|bone|皮肤|筋膜|肌|腺|骨/i.test(l.label));
  });

  return (
    <view class="w-[960px] h-[540px] relative">
      {/* Loading Overlay */}
      <Show when={snap().loading}>
        <view class="absolute inset-0 bg-[#0d141ee8] flex flex-col items-center justify-center gap-3.5" hitPass={false}>
          <SvgIcon name="layers" size={30} color="#14b8a6" />
          <text class="text-2xl font-bold text-[#f1f5f9]">ENT Neck Dissection</text>
          <view class="w-[260px] h-[10px] rounded-[6px] bg-[#1e293b] overflow-hidden">
            <view class="h-[10px] rounded-[6px] bg-[#14b8a6]" style={{ widthPct: snap().loadPct }} />
          </view>
          <text class="text-sm text-[#94a3b8]">{snap().loadLabel}</text>
        </view>
      </Show>

      <Show when={!snap().loading}>
        {/* 3D Projected Anatomical Callout Leader Lines & Pills */}
        <For each={snap().callouts}>
          {(tag) => (
            <view class="absolute inset-0">
              <Show when={tag.lx !== undefined && tag.ly !== undefined}>
                <LeaderLine x1={tag.lx!} y1={tag.ly!} x2={tag.x} y2={tag.y + 10} color={abgr(0x99f6e4, 0xd8)} />
              </Show>
              <view
                class="absolute rounded-[5px] bg-[#0c1016cc] border border-[#ffffff33] px-2 py-0.5"
                style={{ left: tag.x, top: tag.y }}
              >
                <text class="text-2xs font-bold text-[#f1f5f9]">{tag.label}</text>
              </view>
            </view>
          )}
        </For>

        {/* Top-Left Collapsible & Scrollable Layers & Tools Drawer */}
        <view class="absolute top-3 left-3 w-[244px] flex flex-col gap-1.5">
          {/* Header Bar */}
          <view class="w-full h-[34px] rounded-[10px] bg-[#0e1520e4] border border-[#334155] px-2.5 flex flex-row items-center justify-between">
            <view class="flex flex-row items-center gap-2" onPress={props.onBack}>
              <text class="text-sm font-bold text-[#cbd5e1]">‹</text>
              <SvgIcon name="layers" size={14} color="#5eead4" />
              <text class="text-xs font-bold text-[#f1f5f9]">Layers & Tools</text>
            </view>
            <view
              class="h-[22px] px-2 rounded-[6px] bg-[#1e293b] flex items-center justify-center active:scale-95"
              onPress={() => setDrawerOpen((v) => !v)}
            >
              <text class="text-2xs font-bold text-[#5eead4]">{drawerOpen() ? "Hide" : "Show"}</text>
            </view>
          </view>

          {/* Expanded Scrollable Drawer */}
          <Show when={drawerOpen()}>
            <view
              class="w-full rounded-[12px] bg-[#0c131de4] border border-[#2d3c4e] p-2.5 flex flex-col gap-2"
              hitPass={false}
            >
              {/* Quick Category Filter Bar */}
              <view class="w-full flex flex-row items-center justify-between gap-1">
                <For each={FILTER_TABS}>
                  {(tab) => (
                    <view
                      class={filterTab() === tab ? CLS_FILT_ACT : CLS_FILT_IDLE}
                      onPress={() => setFilterTab(tab)}
                    >
                      <text class={filterTab() === tab ? "text-2xs font-bold text-white" : "text-2xs text-[#94a3b8]"}>
                        {tab}
                      </text>
                    </view>
                  )}
                </For>
              </view>

              {/* Native Touch-Scrollable Anatomical Layers List */}
              <Show when={filteredLayers().length > 0}>
                <ScrollView height={212}>
                  <view class="w-full flex flex-col gap-1.5 pr-1.5">
                    <For each={filteredLayers()}>
                      {(layer) => (
                        <view class="w-full flex flex-row items-center gap-1.5 h-[24px]">
                          <view
                            class={layer.checked ? CLS_CB_ON : CLS_CB_OFF}
                            onPress={() => {
                              toggleCheckboxEl(layer.cbEl);
                              refreshNow();
                            }}
                          >
                            <Show when={layer.checked}>
                              <text class="text-2xs font-bold text-[#042f2e]">✓</text>
                            </Show>
                          </view>
                          <view class="w-[7px] h-[7px] rounded-[4px] shrink-0" style={{ bg: layer.color }} />
                          <text class="flex-1 text-xs text-[#e2e8f0]">{layer.label}</text>
                          {/* Draggable Opacity Slider (Taffy widthPct fill!) */}
                          <view
                            class="w-[62px] h-[18px] flex items-center shrink-0"
                            onDrag={(nx) => {
                              setRangeEl(layer.rangeEl, nx);
                              refreshNow();
                            }}
                          >
                            <view class="w-full h-[6px] rounded-[3px] bg-[#1e293b] overflow-hidden">
                              <view
                                class="h-[6px] rounded-[3px] bg-[#14b8a6]"
                                style={{ widthPct: Math.round(layer.opacity * 100) }}
                              />
                            </view>
                          </view>
                        </view>
                      )}
                    </For>
                  </view>
                </ScrollView>
              </Show>

              {/* Extra Toggles (Highlight hand-model, Labels, etc.) */}
              <Show when={snap().extraToggles.length > 0}>
                <view class="w-full flex flex-col gap-1.5 border border-[#1e293b] rounded-[8px] p-1.5 bg-[#0f172a90]">
                  <For each={snap().extraToggles}>
                    {(t) => (
                      <view
                        class="w-full flex flex-row items-center gap-2 h-[20px]"
                        onPress={() => {
                          toggleCheckboxEl(t.el);
                          refreshNow();
                        }}
                      >
                        <view class={t.checked ? CLS_CB_ON : CLS_CB_OFF}>
                          <Show when={t.checked}>
                            <text class="text-2xs font-bold text-[#042f2e]">✓</text>
                          </Show>
                        </view>
                        <text class="flex-1 text-xs text-[#cbd5e1]">{t.label}</text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>

              {/* Display Modes (Realistic / Atlas colours) */}
              <Show when={snap().modeBtns.length > 0}>
                <view class="w-full flex flex-row flex-wrap gap-1.5">
                  <For each={snap().modeBtns}>
                    {(btn) => (
                      <view
                        class={btn.active ? CLS_MODE_ACT : CLS_MODE_IDLE}
                        onPress={() => {
                          clickEl(btn.el);
                          refreshNow();
                        }}
                      >
                        <text class={btn.active ? "text-2xs font-bold text-white" : "text-2xs font-bold text-[#cbd5e1]"}>
                          {btn.label}
                        </text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>
            </view>
          </Show>
        </view>

        {/* Top-Right Camera View Presets */}
        <view class="absolute top-3 right-3 flex flex-row items-center gap-1.5">
          <For each={snap().camBtns}>
            {(btn) => (
              <view
                class={btn.active ? CLS_CAM_ACT : CLS_CAM_IDLE}
                onPress={() => {
                  clickEl(btn.el);
                  refreshNow();
                }}
              >
                <text class={btn.active ? "text-xs font-bold text-white" : "text-xs font-bold text-[#cbd5e1]"}>
                  {btn.label}
                </text>
              </view>
            )}
          </For>
          <view class={CLS_CAM_IDLE} onPress={() => pulseGameKey("KeyL")}>
            <SvgIcon name="eye" size={14} color="#5eead4" />
          </view>
        </view>

        {/* Hovered / Selected Structure Inspector Pill */}
        <Show when={snap().hoverLabel.length > 0}>
          <view class="absolute top-[50px] right-3 rounded-[8px] bg-[#0e1520e4] border border-[#14b8a6] px-3 py-1">
            <text class="text-xs font-bold text-[#99f6e4]">{snap().hoverLabel}</text>
          </view>
        </Show>

        {/* Bottom Surgical Dissection Step Bar */}
        <view class="absolute bottom-3 left-[268px] right-3 flex flex-row items-center justify-end">
          <view class="w-full max-w-[672px] rounded-[12px] bg-[#0e1520e0] border border-[#334155] px-3 py-2 flex flex-row items-center justify-between gap-3">
            <view
              class="w-[34px] h-[34px] rounded-[8px] bg-[#1e293b] border border-[#475569] flex items-center justify-center shrink-0 active:scale-95"
              onPress={() => {
                if (snap().prevBtn) clickEl(snap().prevBtn);
                else pulseGameKey("ArrowLeft");
                refreshNow();
              }}
            >
              <text class="text-base font-bold text-white">‹</text>
            </view>

            <view class="flex-1 flex flex-col gap-0.5">
              <text class="text-sm font-bold text-[#f8fafc]">{snap().stepTitle || "Neck Dissection · Surgical View"}</text>
              <Show when={snap().stepDesc.length > 0}>
                <text class="text-xs text-[#cbd5e1] leading-[15px] text-wrap">{snap().stepDesc.slice(0, 128)}</text>
              </Show>
            </view>

            <view
              class="w-[34px] h-[34px] rounded-[8px] bg-[#0d9488] border border-[#5eead4] flex items-center justify-center shrink-0 active:scale-95"
              onPress={() => {
                if (snap().nextBtn) clickEl(snap().nextBtn);
                else pulseGameKey("ArrowRight");
                refreshNow();
              }}
            >
              <text class="text-base font-bold text-white">›</text>
            </view>
          </view>
        </view>
      </Show>
    </view>
  );
}
