// PocketJS Solid JSX + Tailwind Handheld Library Launcher.
// Exact visual polish matching PR #372: dark slate gallery (#101115), procedural cover art,
// crisp orange focus ring (#ff9145), Select Quality, X Controls & Quality Guide, L1/R1 Resolution,
// Y Benchmark, A Play — compiled at build time into PocketJS styles.bin!

import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { GAMES, type GameSpec } from "../catalog";
import { uploadPocketArt } from "../launcher_art";
import { tw } from "../pocket_solid";
import {
  QUALITIES,
  QUALITY_DESC,
  QUALITY_LABELS,
  RESOLUTIONS,
  type LaunchRequest,
  type QualityMode,
} from "./dom_bridge";

const GAME_META: Record<string, { genre: string; author: string; bindings: [string, string][] }> = {
  candy: {
    genre: "Craft · Touch & Stick",
    author: "Meshy Land",
    bindings: [
      ["Touch / R-Stick", "Pour & shape sugar loop"],
      ["A / Tap", "Press shape, dip & snap"],
      ["Select / Back", "Return to library"],
    ],
  },
  derby: {
    genre: "Action · Arena",
    author: "Meshy Land",
    bindings: [
      ["L-Stick / D-Pad", "Steer & throttle"],
      ["R2 / W", "Gas"],
      ["L2 / S", "Brake & reverse"],
      ["A / Space", "Boost"],
      ["Select / Back", "Return to library"],
    ],
  },
  snowball: {
    genre: "Action · 3D Shooter",
    author: "Meshy Land",
    bindings: [
      ["L-Stick / D-Pad", "Move character"],
      ["A / R2", "Charge & throw snowball"],
      ["B / L1", "Dodge roll"],
      ["Select / Back", "Return to library"],
    ],
  },
  ent: {
    genre: "Anatomy · Interactive",
    author: "Meshy Land",
    bindings: [
      ["Touch Drag / R-Stick", "Orbit surgical camera"],
      ["D-Pad Left / Right", "Step dissection layers"],
      ["Tap Side Panel", "Toggle layers & opacity sliders"],
      ["Select / Back", "Return to library"],
    ],
  },
  bull: {
    genre: "Arcade · Balance",
    author: "Meshy Land",
    bindings: [
      ["A / Space", "Open chute gate"],
      ["L-Stick / L1 / R1", "Counter-lean & balance"],
      ["Tap Controls", "Pick bull & view rankings"],
      ["Select / Back", "Return to library"],
    ],
  },
};

export interface LauncherHandle {
  handleInput: (ev: any) => void;
}

interface LauncherProps {
  statusMessage: () => string;
  onLaunch: (req: LaunchRequest) => void;
  onRegisterInput: (h: LauncherHandle | null) => void;
}

const CLS_KEY_SM = tw("w-[24px] h-[24px] rounded-[12px] bg-[#484d56] flex items-center justify-center shrink-0");
const CLS_KEY_MD = tw("w-[32px] h-[24px] rounded-[6px] bg-[#484d56] flex items-center justify-center shrink-0");
const CLS_KEY_LG = tw("w-[54px] h-[24px] rounded-[6px] bg-[#484d56] flex items-center justify-center shrink-0");
const CLS_KEY_PLAY = tw("w-[24px] h-[24px] rounded-[12px] bg-[#101115] flex items-center justify-center shrink-0");

const CLS_CARD_IDLE = tw(
  "w-[286px] h-[160px] rounded-[10px] bg-[#22252c] border-2 border-[#2a2e38] overflow-hidden flex flex-col active:scale-95",
);
const CLS_CARD_FOCUS = tw(
  "w-[286px] h-[160px] rounded-[10px] bg-[#22252c] border-[3px] border-[#ff9145] overflow-hidden flex flex-col shadow-lg active:scale-95",
);

const CLS_QUAL_IDLE = tw(
  "flex-1 h-[74px] rounded-[8px] bg-[#181b22] border border-[#363941] px-3 py-2 flex flex-col gap-1",
);
const CLS_QUAL_ACTIVE = tw(
  "flex-1 h-[74px] rounded-[8px] bg-[#1f232c] border-2 border-[#ff9145] px-3 py-2 flex flex-col gap-1",
);

export function Launcher(props: LauncherProps) {
  const [selected, setSelected] = createSignal(0);
  const [quality, setQuality] = createSignal<QualityMode>("auto");
  const [resIdx, setResIdx] = createSignal(0); // 540p default
  const [guideOpen, setGuideOpen] = createSignal(false);

  // Upload procedural RGBA cover art textures once when Launcher mounts
  const [markHandle, setMarkHandle] = createSignal(-1);
  const [artHandles, setArtHandles] = createSignal<Record<string, number>>({});

  onMount(() => {
    __native.setResHeight(720);
    setMarkHandle(uploadPocketArt("mark"));
    const map: Record<string, number> = {};
    for (const g of GAMES) map[g.id] = uploadPocketArt(g.id);
    setArtHandles(map);

    props.onRegisterInput({ handleInput });
  });

  onCleanup(() => {
    props.onRegisterInput(null);
    const mh = markHandle();
    if (mh >= 0) __pocket.freeTexture(mh);
    for (const h of Object.values(artHandles())) {
      if (h >= 0) __pocket.freeTexture(h);
    }
  });

  const activeGame = createMemo<GameSpec>(() => GAMES[selected()] || GAMES[0]);
  const activeMeta = createMemo(() => GAME_META[activeGame().id] || { genre: "3D Game", author: "Meshy Land", bindings: [] });
  const resolution = () => RESOLUTIONS[resIdx()];

  function cycleQuality() {
    const i = (QUALITIES.indexOf(quality()) + 1) % QUALITIES.length;
    setQuality(QUALITIES[i]);
  }

  function stepResolution(delta: number) {
    setResIdx((i) => (i + delta + RESOLUTIONS.length) % RESOLUTIONS.length);
  }

  function launchSelected(benchmark: boolean) {
    props.onLaunch({
      game: activeGame(),
      quality: quality(),
      resolution: resolution(),
      benchmark,
    });
  }

  let stickNavCooldown = 0;

  function moveSelection(dx: number, dy: number) {
    if (guideOpen()) {
      if (dx !== 0) {
        const i = (QUALITIES.indexOf(quality()) + (dx > 0 ? 1 : -1) + QUALITIES.length) % QUALITIES.length;
        setQuality(QUALITIES[i]);
      }
      return;
    }
    const cols = 3;
    const cur = selected();
    let col = cur % cols;
    let row = (cur / cols) | 0;
    if (dx !== 0) col = (col + dx + cols) % cols;
    if (dy !== 0) row = (row + dy + 2) % 2;
    let next = row * cols + col;
    if (next >= GAMES.length) next = GAMES.length - 1;
    setSelected(next);
  }

  function handleInput(ev: any) {
    if (ev.t === "pad" && ev.a === "down") {
      switch (ev.b) {
        case "left": moveSelection(-1, 0); break;
        case "right": moveSelection(1, 0); break;
        case "up": moveSelection(0, -1); break;
        case "down": moveSelection(0, 1); break;
        case "a": case "start": launchSelected(false); break;
        case "y": launchSelected(true); break;
        case "x": setGuideOpen((v) => !v); break;
        case "b": if (guideOpen()) setGuideOpen(false); break;
        case "select": cycleQuality(); break;
        case "l1": stepResolution(-1); break;
        case "r1": stepResolution(1); break;
      }
    } else if (ev.t === "axes") {
      const now = __native.now();
      if (now - stickNavCooldown < 200) return;
      if (ev.lx < -0.55 || ev.hx < -0.5) { stickNavCooldown = now; moveSelection(-1, 0); }
      else if (ev.lx > 0.55 || ev.hx > 0.5) { stickNavCooldown = now; moveSelection(1, 0); }
      else if (ev.ly < -0.55 || ev.hy < -0.5) { stickNavCooldown = now; moveSelection(0, -1); }
      else if (ev.ly > 0.55 || ev.hy > 0.5) { stickNavCooldown = now; moveSelection(0, 1); }
    }
  }

  return (
    <view class="w-[960px] h-[540px] bg-[#101115] flex flex-col justify-between px-8 py-[18px]" hitPass={false}>
      {/* Header Bar */}
      <view class="w-full h-[46px] flex flex-row items-center justify-between shrink-0">
        {/* Brand Left */}
        <view class="flex flex-row items-center gap-3">
          <image class="w-[40px] h-[40px] rounded-[8px]" src={markHandle()} />
          <text class="text-2xl font-bold text-[#f5f4ef]">ThreeRT</text>
          <view class="w-[1px] h-[22px] bg-[#363941]" />
          <text class="text-base text-[#b3b8c2]">Meshy Land</text>
        </view>

        {/* Controls Right: Quality, Controls Guide, Resolution */}
        <view class="flex flex-row items-center gap-3">
          <view
            class="w-[178px] h-[44px] rounded-[10px] bg-[#22252c] px-2.5 flex flex-row items-center gap-2.5"
            onPress={cycleQuality}
          >
            <view class={CLS_KEY_LG}>
              <text class="text-xs font-bold text-[#f5f4ef] text-center">Select</text>
            </view>
            <view class="flex flex-col flex-1 items-center">
              <text class="text-2xs font-bold text-[#b3b8c2]">Quality</text>
              <text class="text-sm font-bold text-[#f5f4ef]">{QUALITY_LABELS[quality()]}</text>
            </view>
          </view>

          <view
            class="w-[134px] h-[44px] rounded-[10px] bg-[#22252c] px-3 flex flex-row items-center gap-2.5"
            onPress={() => setGuideOpen((v) => !v)}
          >
            <view class={CLS_KEY_SM}>
              <text class="text-xs font-bold text-[#f5f4ef] text-center">X</text>
            </view>
            <text class="text-sm font-bold text-[#f5f4ef]">{guideOpen() ? "Library" : "Controls"}</text>
          </view>

          <view class="w-[154px] h-[44px] rounded-[10px] bg-[#22252c] px-2 flex flex-row items-center justify-between">
            <view class={CLS_KEY_MD} onPress={() => stepResolution(-1)}>
              <text class="text-xs font-bold text-[#f5f4ef] text-center">L1</text>
            </view>
            <text class="text-base font-bold text-[#f5f4ef] text-center">{`${resolution()}p`}</text>
            <view class={CLS_KEY_MD} onPress={() => stepResolution(1)}>
              <text class="text-xs font-bold text-[#f5f4ef] text-center">R1</text>
            </view>
          </view>
        </view>
      </view>

      {/* Main Stage: 3x2 Game Gallery OR Controls & Quality Guide */}
      <Show
        when={!guideOpen()}
        fallback={
          <view class="w-[896px] h-[338px] rounded-[12px] bg-[#22252c] p-[18px] flex flex-col justify-between">
            <view class="w-full flex flex-row gap-6 flex-1">
              {/* Left: Cover preview + description */}
              <view class="w-[320px] flex flex-col gap-3 shrink-0">
                <image
                  class="w-[320px] h-[160px] rounded-[8px]"
                  src={artHandles()[activeGame().id] ?? -1}
                />
                <text class="text-sm text-[#b3b8c2] leading-[19px] text-wrap">{activeGame().hint}</text>
              </view>

              <view class="w-[1px] h-[214px] bg-[#363941] shrink-0" />

              {/* Right: Key bindings table */}
              <view class="flex-1 flex flex-col gap-1.5">
                <text class="text-lg font-bold text-[#ff9145]">{`${activeGame().shortTitle} · Controls`}</text>
                <For each={activeMeta().bindings}>
                  {(row) => (
                    <view class="w-full h-[32px] border border-[#2d313b] rounded-[6px] bg-[#1a1d24] px-3 flex flex-row items-center justify-between">
                      <text class="text-xs font-bold text-[#b3b8c2]">{row[0]}</text>
                      <text class="text-sm text-[#f5f4ef]">{row[1]}</text>
                    </view>
                  )}
                </For>
              </view>
            </view>

            {/* Bottom: 3 Quality Preset Cards */}
            <view class="w-full flex flex-row gap-2.5 shrink-0">
              <For each={QUALITIES}>
                {(m) => (
                  <view
                    class={quality() === m ? CLS_QUAL_ACTIVE : CLS_QUAL_IDLE}
                    onPress={() => setQuality(m)}
                  >
                    <text class={quality() === m ? "text-base font-bold text-[#ff9145]" : "text-base font-bold text-[#f5f4ef]"}>
                      {QUALITY_LABELS[m]}
                    </text>
                    <text class="text-xs text-[#b3b8c2] leading-[15px] text-wrap">{QUALITY_DESC[m]}</text>
                  </view>
                )}
              </For>
            </view>
          </view>
        }
      >
        <view class="w-[896px] h-[338px] flex flex-row flex-wrap gap-[18px] items-start">
          <For each={GAMES}>
            {(g, idx) => (
              <view
                class={selected() === idx() ? CLS_CARD_FOCUS : CLS_CARD_IDLE}
                onPress={() => {
                  if (selected() === idx()) launchSelected(false);
                  else setSelected(idx());
                }}
              >
                <view class="w-full h-[120px] relative overflow-hidden">
                  <image class="w-full h-[120px] rounded-[8px]" src={artHandles()[g.id] ?? -1} />
                  <view class="absolute top-2.5 left-2.5 w-[56px] h-[22px] rounded-[6px] bg-[#171923d8] flex items-center justify-center">
                    <text class="text-xs font-bold text-[#f5f4ef] text-center">60 fps</text>
                  </view>
                </view>
                <view class="w-full flex-1 px-3.5 flex flex-row items-center justify-between">
                  <text class={selected() === idx() ? "text-base font-bold text-[#ff9145]" : "text-base font-bold text-[#f5f4ef]"}>
                    {g.shortTitle}
                  </text>
                  <text class="text-xs text-[#b3b8c2]">{`${g.defaultResH}p`}</text>
                </view>
              </view>
            )}
          </For>
        </view>
      </Show>

      {/* Footer Shelf: Selected Game Info + Benchmark + Play */}
      <view class="w-full h-[98px] flex flex-row items-center justify-between shrink-0">
        <view class="flex-1 pr-4 flex flex-col gap-1">
          <text class="text-xl font-bold text-[#f5f4ef]">{activeGame().title}</text>
          <text class="text-xs text-[#b3b8c2]">
            {`${activeMeta().genre}  ·  ${activeMeta().author}  ·  PocketJS Solid + GLES3`}
          </text>
          <text class="text-sm text-[#e4e4e7] leading-[18px] text-wrap">{activeGame().hint}</text>
        </view>

        <view class="flex flex-row items-center gap-3 shrink-0">
          <view
            class="w-[154px] h-[54px] rounded-[10px] bg-[#22252c] border border-[#363941] px-3.5 flex flex-row items-center gap-3"
            onPress={() => launchSelected(true)}
          >
            <view class={CLS_KEY_SM}>
              <text class="text-xs font-bold text-[#f5f4ef] text-center">Y</text>
            </view>
            <text class="text-base font-bold text-[#f5f4ef]">Benchmark</text>
          </view>

          <view
            class="w-[134px] h-[54px] rounded-[10px] bg-[#ff9145] px-4 flex flex-row items-center gap-3 shadow-md"
            onPress={() => launchSelected(false)}
          >
            <view class={CLS_KEY_PLAY}>
              <text class="text-xs font-bold text-[#ff9145] text-center">A</text>
            </view>
            <text class="text-lg font-bold text-[#101115]">Play</text>
          </view>
        </view>
      </view>

      {/* Optional Status Toast Banner */}
      <Show when={props.statusMessage().length > 0}>
        <view class="absolute bottom-[112px] left-[200px] w-[560px] h-[38px] rounded-[10px] bg-[#141820f2] border border-[#52b788] px-4 flex items-center justify-center">
          <text class="text-sm text-[#f5f4ef] text-center">{props.statusMessage()}</text>
        </view>
      </Show>
    </view>
  );
}
