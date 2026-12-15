// Christmas Crunchy Candy v4 — 1:1 PocketJS Solid JSX + Tailwind Panel.
// Authentic festive bakery workbench:
// - Top-left frosted step capsule (Shape / Dip / Snap)
// - Top-right vector Sound / Language / Reset controls
// - Top-center warm parchment prompt banner
// - Bottom grouped workbench dock: Cookie Cutters (with SVG silhouettes) | Sculpt Tools |
//   Real Frosting Color Swatches (Ginger/Cream/Mint/Berry/Cocoa/Snow) | Undo | Primary CTA

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { abgr, tw } from "../pocket_solid";
import { clickEl, elById, elText, getLoadingProgress, isElVisible, qAll } from "./dom_bridge";
import { SvgIcon } from "./ui_kit";

interface CandyBtn {
  key: string;
  label: string;
  active: boolean;
  disabled: boolean;
  icon?: string;
  swatch?: number;
  el: any;
}

interface CandySnapshot {
  loading: boolean;
  loadPct: number;
  loadLabel: string;
  steps: CandyBtn[];
  soundBtn: CandyBtn | null;
  muted: boolean;
  langBtn: CandyBtn | null;
  resetBtn: CandyBtn | null;
  prompt: string;
  subPrompt: string;
  shapes: CandyBtn[];
  tools: CandyBtn[];
  colors: CandyBtn[];
  undoBtn: CandyBtn | null;
  cta: CandyBtn | null;
}

const SWATCH_COLORS: Array<[RegExp, number]> = [
  [/ginger|姜饼|焦糖|caramel/i, abgr(0xc87a3b)],
  [/cream|奶油|香草|vanilla/i, abgr(0xf5e8c8)],
  [/mint|薄荷/i, abgr(0x6ee7b7)],
  [/berry|pink|草莓|莓|粉/i, abgr(0xf472b6)],
  [/cocoa|choc|可可|巧克/i, abgr(0x5c341d)],
  [/snow|white|雪|白/i, abgr(0xf8fafc)],
  [/dark|黑巧/i, abgr(0x2e1a11)],
  [/matcha|抹茶|绿/i, abgr(0x65a30d)],
  [/gold|金|honey|蜜/i, abgr(0xf59e0b)],
  [/red|cherry|红|樱桃|cranberry/i, abgr(0xdc2626)],
  [/blue|蓝|ice|冰/i, abgr(0x38bdf8)],
  [/sprinkle|糖针|彩/i, abgr(0xe879f9)],
];

const SHAPE_ICONS: Array<[RegExp, string]> = [
  [/gingerbread|姜饼人/i, "ginger"],
  [/tree|圣诞树|树/i, "tree"],
  [/stocking|圣诞袜|袜/i, "stocking"],
  [/snowman|雪人/i, "snowman"],
];

function matchSwatch(label: string): number | undefined {
  for (const [re, col] of SWATCH_COLORS) {
    if (re.test(label)) return col;
  }
  return undefined;
}

function matchShapeIcon(label: string): string | undefined {
  for (const [re, ico] of SHAPE_ICONS) {
    if (re.test(label)) return ico;
  }
  return undefined;
}

function isExactStep(s: string): boolean {
  return /^(shape|dip|snap|塑形|蘸料|掰开|1\s*shape|2\s*dip|3\s*snap)$/i.test(s.trim());
}

function isPrimaryCta(s: string): boolean {
  return /^(dip it!?|snap it!?|continue|next|done|again|new candy|start|play|eat|继续|下一步|再来|完成|蘸糖|掰开它!?)$/i.test(s.trim())
    || /(dip it|snap it|new candy|play again|continue)/i.test(s);
}

function isSculptTool(s: string): boolean {
  return /^(add|carve|draw|paint|erase|smooth|sprinkle|加|刻|画|涂|撒)$/i.test(s.trim());
}

function readCandyDom(): CandySnapshot {
  const load = getLoadingProgress();
  const ui = elById("ui");
  const steps: CandyBtn[] = [];
  const shapes: CandyBtn[] = [];
  const tools: CandyBtn[] = [];
  const colors: CandyBtn[] = [];
  let soundBtn: CandyBtn | null = null;
  let muted = false;
  let langBtn: CandyBtn | null = null;
  let resetBtn: CandyBtn | null = null;
  let undoBtn: CandyBtn | null = null;
  let cta: CandyBtn | null = null;
  let prompt = "";
  let subPrompt = "";

  if (ui && isElVisible(ui)) {
    const btns = qAll("button", ui).filter((b) => isElVisible(b));
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      const label = elText(b);
      const aria = String(b.getAttribute?.("aria-label") || "").trim();
      const cls = String(b.className || "");
      const active =
        b.getAttribute?.("aria-pressed") === "true" ||
        b.getAttribute?.("aria-current") === "step" ||
        /\b(active|selected|on|cur|current)\b/i.test(cls);
      const disabled = !!b.disabled;

      // Audio / Mute button
      if (/sound|mute|audio|声音|静音/i.test(aria) || (!label && b.innerHTML?.includes("path"))) {
        muted = /\b(off|muted)\b/i.test(cls) || b.getAttribute?.("aria-pressed") === "true";
        soundBtn = { key: `snd:${i}`, label: muted ? "Muted" : "Sound", active: !muted, disabled, el: b };
        continue;
      }
      // Language toggle
      if (/^(en|zh|中文|繁|简)$/i.test(label) || /lang|语言/i.test(aria)) {
        langBtn = { key: `lang:${i}`, label: label || "EN", active, disabled, el: b };
        continue;
      }
      // Restart / Reset
      if (/^(reset|restart|↻|↺|⟲|重来)$/i.test(label) || /restart|reset/i.test(aria)) {
        resetBtn = { key: `rst:${i}`, label: label || "Reset", active, disabled, el: b };
        continue;
      }
      if (!label) continue;

      // Undo
      if (/^(undo|撤销|撤回)$/i.test(label)) {
        undoBtn = { key: `undo:${i}`, label, active, disabled, el: b };
        continue;
      }
      // Exact Step Tabs (Shape / Dip / Snap)
      if (isExactStep(label)) {
        steps.push({ key: `st:${i}:${label}`, label, active, disabled, el: b });
        continue;
      }
      // Primary Action CTA (Dip it!, Snap it!, Continue, Again...)
      if (isPrimaryCta(label)) {
        cta = { key: `cta:${i}:${label}`, label, active, disabled, el: b };
        continue;
      }
      // Shape presets
      const shapeIco = matchShapeIcon(label);
      if (shapeIco) {
        shapes.push({ key: `sh:${i}:${label}`, label, active, disabled, icon: shapeIco, el: b });
        continue;
      }
      // Sculpt tools
      if (isSculptTool(label)) {
        tools.push({ key: `tl:${i}:${label}`, label, active, disabled, el: b });
        continue;
      }
      // Frosting / Glaze colors (or remaining options)
      const swatch = matchSwatch(label);
      if (swatch !== undefined) {
        colors.push({ key: `cl:${i}:${label}`, label, active, disabled, swatch, el: b });
      } else {
        shapes.push({ key: `ex:${i}:${label}`, label, active, disabled, el: b });
      }
    }

    // Prompt text outside buttons
    const texts: string[] = [];
    const seen = new Set<string>();
    const walk = (n: any) => {
      if (!n || !isElVisible(n)) return;
      const tag = String(n.tagName || "").toUpperCase();
      if (tag === "BUTTON" || tag === "STYLE" || tag === "SCRIPT" || tag === "SVG") return;
      if (n.childNodes) {
        let direct = "";
        for (const ch of n.childNodes) {
          if (ch.nodeType === 3) direct += ch.textContent || "";
        }
        const cleaned = direct.replace(/\s+/g, " ").trim();
        if (cleaned.length >= 2 && !seen.has(cleaned)) {
          seen.add(cleaned);
          texts.push(cleaned);
        }
        for (const ch of n.childNodes) {
          if (ch.nodeType === 1) walk(ch);
        }
      }
    };
    walk(ui);
    if (texts.length > 0) prompt = texts[0];
    if (texts.length > 1) subPrompt = texts[1];
  }

  return {
    loading: load.visible,
    loadPct: load.pct,
    loadLabel: load.label,
    steps,
    soundBtn,
    muted,
    langBtn,
    resetBtn,
    prompt,
    subPrompt,
    shapes,
    tools,
    colors,
    undoBtn,
    cta,
  };
}

const CLS_STEP_IDLE = tw("h-[30px] px-3.5 rounded-[15px] bg-transparent flex items-center justify-center active:scale-95");
const CLS_STEP_ACT = tw("h-[30px] px-4 rounded-[15px] bg-[#fff1d6] flex items-center justify-center");
const CLS_CIRCLE_TOOL = tw("w-[36px] h-[36px] rounded-[18px] bg-[#2a1912d4] border border-[#7c533c] flex items-center justify-center active:scale-95");
const CLS_CHIP_IDLE = tw("h-[36px] px-3 rounded-[10px] bg-[#311e16e0] border border-[#6e4934] flex flex-row items-center gap-1.5 active:scale-95");
const CLS_CHIP_ACT = tw("h-[36px] px-3 rounded-[10px] bg-[#f8cf86] border-2 border-[#fff7e6] flex flex-row items-center gap-1.5");
const CLS_SWATCH_IDLE = tw("h-[34px] px-2.5 rounded-[17px] bg-[#2a1912d8] border border-[#6e4934] flex flex-row items-center gap-1.5 active:scale-95");
const CLS_SWATCH_ACT = tw("h-[34px] px-2.5 rounded-[17px] bg-[#fff1d6] border-2 border-[#f59e0b] flex flex-row items-center gap-1.5");
const CLS_CTA_BTN = tw("h-[38px] px-5 rounded-[19px] bg-[#d9483b] border-2 border-[#fecaca] flex items-center justify-center active:scale-95");

export function CandyPanel(props: { onBack: () => void }) {
  const [snap, setSnap] = createSignal<CandySnapshot>(readCandyDom());
  let lastSig = "";

  onMount(() => {
    const timer = setInterval(() => {
      const next = readCandyDom();
      const sig = JSON.stringify([
        next.loading, Math.round(next.loadPct), next.muted,
        next.prompt, next.subPrompt,
        next.steps.map((b) => [b.label, b.active]),
        next.shapes.map((b) => [b.label, b.active, b.disabled]),
        next.tools.map((b) => [b.label, b.active, b.disabled]),
        next.colors.map((b) => [b.label, b.active, b.disabled]),
        next.undoBtn ? [next.undoBtn.disabled] : null,
        next.cta ? [next.cta.label, next.cta.disabled] : null,
        next.langBtn?.label,
      ]);
      if (sig !== lastSig) {
        lastSig = sig;
        setSnap(next);
      }
    }, 90);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <view class="w-[960px] h-[540px] relative">
      {/* Loading Overlay */}
      <Show when={snap().loading}>
        <view class="absolute inset-0 bg-[#1e120ee8] flex flex-col items-center justify-center gap-3.5" hitPass={false}>
          <text class="text-2xl font-bold text-[#ffebc2]">Christmas Crunchy Candy</text>
          <view class="w-[260px] h-[10px] rounded-[6px] bg-[#3a241b] overflow-hidden">
            <view class="h-[10px] rounded-[6px] bg-[#f59e0b]" style={{ widthPct: snap().loadPct }} />
          </view>
          <text class="text-sm text-[#e6c8a8]">{snap().loadLabel}</text>
        </view>
      </Show>

      <Show when={!snap().loading}>
        {/* Top Bar: Frosted Step Capsule + Right Tools */}
        <view class="absolute top-3 left-4 right-4 flex flex-row items-center justify-between">
          <view class="flex flex-row items-center gap-2.5">
            <view class={CLS_CIRCLE_TOOL} onPress={props.onBack}>
              <text class="text-base font-bold text-[#fde6c4]">‹</text>
            </view>

            <Show when={snap().steps.length > 0}>
              <view class="h-[38px] px-1.5 rounded-[19px] bg-[#24150fd4] border border-[#78513b] flex flex-row items-center gap-1">
                <For each={snap().steps}>
                  {(btn) => (
                    <view class={btn.active ? CLS_STEP_ACT : CLS_STEP_IDLE} onPress={() => clickEl(btn.el)}>
                      <text class={btn.active ? "text-xs font-bold text-[#331a0d]" : "text-xs font-bold text-[#f9e7cf]"}>
                        {btn.label}
                      </text>
                    </view>
                  )}
                </For>
              </view>
            </Show>
          </view>

          {/* Right: Sound icon, Language pill, Reset */}
          <view class="flex flex-row items-center gap-2">
            <Show when={snap().soundBtn}>
              {(sb) => (
                <view class={CLS_CIRCLE_TOOL} onPress={() => clickEl(sb().el)}>
                  <SvgIcon name={snap().muted ? "muted" : "sound"} size={17} color="#fde6c4" />
                </view>
              )}
            </Show>
            <Show when={snap().langBtn}>
              {(lb) => (
                <view class={CLS_CIRCLE_TOOL} onPress={() => clickEl(lb().el)}>
                  <text class="text-xs font-bold text-[#fde6c4]">{lb().label}</text>
                </view>
              )}
            </Show>
            <Show when={snap().resetBtn}>
              {(rb) => (
                <view
                  class="h-[36px] px-3 rounded-[18px] bg-[#2a1912d4] border border-[#7c533c] flex items-center justify-center active:scale-95"
                  onPress={() => clickEl(rb().el)}
                >
                  <text class="text-xs font-bold text-[#fde6c4]">{rb().label}</text>
                </view>
              )}
            </Show>
          </view>
        </view>

        {/* Warm Parchment Prompt Banner */}
        <Show when={snap().prompt.length > 0}>
          <view class="absolute top-[56px] left-[200px] w-[560px] flex flex-col items-center">
            <view class="rounded-[14px] bg-[#241610dc] border border-[#926346] px-4 py-1.5 flex flex-col items-center gap-0.5">
              <text class="text-sm font-bold text-[#fff5e4] text-center">{snap().prompt}</text>
              <Show when={snap().subPrompt.length > 0}>
                <text class="text-xs text-[#e3c3a0] text-center">{snap().subPrompt}</text>
              </Show>
            </view>
          </view>
        </Show>

        {/* Bottom Grouped Festive Workbench Dock */}
        <Show when={snap().shapes.length > 0 || snap().tools.length > 0 || snap().colors.length > 0 || snap().cta !== null}>
          <view class="absolute bottom-5 left-4 right-4 flex flex-col items-center gap-2">
            {/* Row 1: Cookie Shapes | Sculpt Tools | Undo */}
            <Show when={snap().shapes.length > 0 || snap().tools.length > 0 || snap().undoBtn !== null}>
              <view class="rounded-[14px] bg-[#1e120dd6] border border-[#6e4a36] px-3 py-1.5 flex flex-row items-center justify-center gap-2">
                <For each={snap().shapes}>
                  {(btn) => (
                    <view
                      class={btn.active ? CLS_CHIP_ACT : CLS_CHIP_IDLE}
                      style={btn.disabled ? { opacity: 0.4 } : undefined}
                      onPress={() => !btn.disabled && clickEl(btn.el)}
                    >
                      <Show when={btn.icon}>
                        {(ico) => <SvgIcon name={ico()} size={15} color={btn.active ? "#331a0d" : "#fde6c4"} filled={true} />}
                      </Show>
                      <text class={btn.active ? "text-xs font-bold text-[#2e170a]" : "text-xs font-bold text-[#fff3e0]"}>
                        {btn.label}
                      </text>
                    </view>
                  )}
                </For>

                <Show when={snap().shapes.length > 0 && snap().tools.length > 0}>
                  <view class="w-[1px] h-[24px] bg-[#6e4a36]" />
                </Show>

                <For each={snap().tools}>
                  {(btn) => (
                    <view
                      class={btn.active ? CLS_CHIP_ACT : CLS_CHIP_IDLE}
                      style={btn.disabled ? { opacity: 0.4 } : undefined}
                      onPress={() => !btn.disabled && clickEl(btn.el)}
                    >
                      <Show when={/draw|paint/i.test(btn.label)}>
                        <SvgIcon name="brush" size={14} color={btn.active ? "#2e170a" : "#fde6c4"} />
                      </Show>
                      <text class={btn.active ? "text-xs font-bold text-[#2e170a]" : "text-xs font-bold text-[#fff3e0]"}>
                        {btn.label}
                      </text>
                    </view>
                  )}
                </For>

                <Show when={snap().undoBtn}>
                  {(u) => (
                    <view
                      class={CLS_CHIP_IDLE}
                      style={u().disabled ? { opacity: 0.35 } : undefined}
                      onPress={() => !u().disabled && clickEl(u().el)}
                    >
                      <SvgIcon name="undo" size={14} color="#fde6c4" />
                      <text class="text-xs font-bold text-[#fde6c4]">{u().label}</text>
                    </view>
                  )}
                </Show>
              </view>
            </Show>

            {/* Row 2: Real Frosting Color Swatches + Primary CTA ("Dip it!" / "Snap it!") */}
            <Show when={snap().colors.length > 0 || snap().cta !== null}>
              <view class="flex flex-row items-center justify-center gap-2.5">
                <view class="flex flex-row items-center">
                  <Show when={snap().colors.length > 0}>
                    <view class="rounded-[20px] bg-[#1e120dd6] border border-[#6e4a36] px-2.5 py-1 flex flex-row items-center gap-1.5">
                      <For each={snap().colors}>
                        {(btn) => (
                          <view
                            class={btn.active ? CLS_SWATCH_ACT : CLS_SWATCH_IDLE}
                            style={btn.disabled ? { opacity: 0.4 } : undefined}
                            onPress={() => !btn.disabled && clickEl(btn.el)}
                          >
                            <view
                              class="w-[14px] h-[14px] rounded-[7px] border border-[#ffffff99] shrink-0"
                              style={{ bg: btn.swatch }}
                            />
                            <text class={btn.active ? "text-xs font-bold text-[#2e170a]" : "text-xs font-bold text-[#fff3e0]"}>
                              {btn.label}
                            </text>
                          </view>
                        )}
                      </For>
                    </view>
                  </Show>
                </view>

                <view class="flex flex-row items-center">
                  <Show when={snap().cta}>
                    {(cta) => (
                      <view
                        class={CLS_CTA_BTN}
                        style={cta().disabled ? { opacity: 0.45 } : undefined}
                        onPress={() => !cta().disabled && clickEl(cta().el)}
                      >
                        <text class="text-sm font-bold text-white">{cta().label}</text>
                      </view>
                    )}
                  </Show>
                </view>
              </view>
            </Show>
          </view>
        </Show>
      </Show>
    </view>
  );
}
