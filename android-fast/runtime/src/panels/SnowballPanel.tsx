// Snowball Showdown v9 — 1:1 PocketJS Solid JSX + Tailwind Panel.
// Upgraded with:
// - Proper leaderboard header separation ("Free-for-all · damage") + ranked players with avatar color badges
// - Native PocketJS <ArcRing> radial snowball charge gauge + vector snowflake/pause icons
// - Winter frosted glass lobby with character selector & native active:scale-95 feedback

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { abgr, tw } from "../pocket_solid";
import {
  clickEl,
  dispatchGameKey,
  elById,
  elText,
  getLoadingProgress,
  isElVisible,
  parseCssPercent,
  pulseGameKey,
  qAll,
  qOne,
} from "./dom_bridge";
import { ArcRing, SvgIcon } from "./ui_kit";

interface CharBtn {
  label: string;
  active: boolean;
  dotColor: number;
  el: any;
}

interface BoardRow {
  rank: string;
  name: string;
  score: string;
  isMe: boolean;
  avatarColor: number;
}

interface SnowballSnapshot {
  loading: boolean;
  loadPct: number;
  loadLabel: string;
  homeOpen: boolean;
  playerName: string;
  chars: CharBtn[];
  timer: string;
  boardHeaderLeft: string;
  boardHeaderRight: string;
  board: BoardRow[];
  bossText: string;
  bossPct: number;
  banner: string;
  ammoText: string;
  chargePct: number;
  frozenText: string;
  frozenPct: number;
  pauseOpen: boolean;
  resultOpen: boolean;
  resultTitle: string;
  resultSub: string;
}

const AVATAR_PALETTE = [
  abgr(0xef4444), // Santa red
  abgr(0x22c55e), // Elf green
  abgr(0x38bdf8), // Penguin sky
  abgr(0xf59e0b), // Reindeer amber
  abgr(0xa855f7), // Nutcracker violet
  abgr(0xf472b6), // Beanie pink
];

function colorForCharacter(name: string, idx: number): number {
  if (/santa|圣诞/i.test(name)) return abgr(0xef4444);
  if (/elf|精灵/i.test(name)) return abgr(0x22c55e);
  if (/penguin|企鹅/i.test(name)) return abgr(0x38bdf8);
  if (/reindeer|deer|驯鹿/i.test(name)) return abgr(0xf59e0b);
  if (/nutcracker|胡桃/i.test(name)) return abgr(0xa855f7);
  if (/beanie|girl|雪帽/i.test(name)) return abgr(0xf472b6);
  return AVATAR_PALETTE[idx % AVATAR_PALETTE.length];
}

function readSnowballDom(): SnowballSnapshot {
  const load = getLoadingProgress();
  const homeEl = elById("sb-home");
  const pauseEl = elById("sb-pause");
  const resultEl = elById("sb-result");
  const homeOpen = isElVisible(homeEl);

  const chars: CharBtn[] = [];
  if (homeOpen && homeEl) {
    let idx = 0;
    for (const b of qAll("button", homeEl)) {
      const id = b.id || "";
      if (id === "sb-go" || id === "sb-dice" || id === "sb-set" || id === "sb-friends" || id === "sb-custom") continue;
      const lbl = elText(b);
      if (!lbl || lbl.length > 24) continue;
      const active =
        b.classList?.contains("on") ||
        b.classList?.contains("sel") ||
        b.classList?.contains("active") ||
        b.getAttribute?.("aria-pressed") === "true";
      chars.push({ label: lbl, active, dotColor: colorForCharacter(lbl, idx++), el: b });
    }
  }

  // Leaderboard (#sb-board): properly separate header row from ranked player rows!
  let boardHeaderLeft = "Free-for-all";
  let boardHeaderRight = "Damage";
  const board: BoardRow[] = [];
  const boardEl = elById("sb-board");
  if (boardEl && isElVisible(boardEl)) {
    const items = boardEl.children || [];
    let rankNum = 1;
    for (let i = 0; i < items.length && board.length < 6; i++) {
      const row = items[i];
      const raw = elText(row);
      if (!raw) continue;
      const spans = qAll("span,b,em,strong,i", row).map((s) => elText(s)).filter(Boolean);
      const isHeader =
        row.classList?.contains("hd") ||
        row.classList?.contains("head") ||
        row.classList?.contains("title") ||
        /free-for-all|damage|score|排名|混战|伤害/i.test(raw);

      if (isHeader && i === 0) {
        if (spans.length >= 2) {
          boardHeaderLeft = spans[0];
          boardHeaderRight = spans[spans.length - 1];
        } else {
          const parts = raw.split(/\s+/);
          boardHeaderLeft = parts[0] || "Free-for-all";
          boardHeaderRight = parts.slice(1).join(" ") || "Damage";
        }
        continue;
      }

      const isMe = row.classList?.contains("me") || row.classList?.contains("self") || row.classList?.contains("you");
      let name = raw;
      let score = "0";
      if (spans.length >= 2) {
        score = spans[spans.length - 1];
        name = spans[spans.length - 2];
      } else {
        const parts = raw.split(/\s+/);
        if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) {
          score = parts[parts.length - 1];
          name = parts.slice(0, -1).join(" ");
        }
      }
      // Clean leading bot emoji or stray whitespace
      name = name.replace(/^[\d#.)\s]+/, "").trim() || `Player ${rankNum}`;
      board.push({
        rank: `${rankNum}`,
        name,
        score,
        isMe,
        avatarColor: isMe ? abgr(0x38bdf8) : colorForCharacter(name, rankNum - 1),
      });
      rankNum++;
    }
  }

  const bossEl = elById("sb-boss");
  const bossVisible = isElVisible(bossEl);
  const bossFill = bossEl ? qOne(".fill,i,progress", bossEl) : null;

  const frostEl = elById("sb-frozen") || elById("sb-frost");
  const frostVisible = isElVisible(frostEl);
  const escFill = elById("sb-esc");

  const chargeEl = elById("sb-charge");
  const chargePct = chargeEl && isElVisible(chargeEl) ? parseCssPercent(chargeEl.style?.width || "0") : 0;

  const resultOpen = isElVisible(resultEl);
  const resultTitle = resultOpen ? elText(qOne("h1,h2,.ribbon", resultEl)) || "Match Complete" : "";
  const resultSub = resultOpen ? elText(qOne("p,.sub,.stats", resultEl)) : "";

  const nameInput = elById("sb-name");
  const playerName = String(nameInput?.value || elText(nameInput) || "Snowballer");

  return {
    loading: load.visible,
    loadPct: load.pct,
    loadLabel: load.label || "Piling up the village square...",
    homeOpen,
    playerName,
    chars: chars.slice(0, 8),
    timer: elText(elById("sb-timer")),
    boardHeaderLeft,
    boardHeaderRight,
    board,
    bossText: bossVisible ? elText(bossEl) : "",
    bossPct: bossVisible && bossFill?.style?.width ? parseCssPercent(bossFill.style.width) : 0,
    banner: isElVisible(elById("sb-banner")) ? elText(elById("sb-banner")) : "",
    ammoText: isElVisible(elById("sb-bottom")) ? elText(elById("sb-bottom")) : "",
    chargePct,
    frozenText: frostVisible ? elText(frostEl) : "",
    frozenPct: frostVisible && escFill?.style?.width ? parseCssPercent(escFill.style.width) : 0,
    pauseOpen: isElVisible(pauseEl) && !homeOpen && !resultOpen,
    resultOpen,
    resultTitle,
    resultSub,
  };
}

const CLS_CHAR_IDLE = tw("h-[36px] px-3 rounded-[10px] bg-[#172842e4] border border-[#385d8a] flex flex-row items-center gap-1.5 active:scale-95");
const CLS_CHAR_ACT = tw("h-[36px] px-3 rounded-[10px] bg-[#38bdf8] border-2 border-[#e0f2fe] flex flex-row items-center gap-1.5");
const CLS_ACT_BTN = tw("h-[44px] px-4 rounded-[12px] bg-[#0f1f36d4] border border-[#4f79a8] flex items-center justify-center active:scale-95");
const CLS_THROW_BTN = tw("w-[88px] h-[54px] rounded-[14px] bg-[#0284c7e4] border-2 border-[#7dd3fc] flex items-center justify-center active:scale-95");

export function SnowballPanel(props: { onBack: () => void }) {
  const [snap, setSnap] = createSignal<SnowballSnapshot>(readSnowballDom());
  let lastSig = "";

  onMount(() => {
    const timer = setInterval(() => {
      const next = readSnowballDom();
      const sig = JSON.stringify([
        next.loading, Math.round(next.loadPct), next.homeOpen, next.playerName,
        next.chars.map((c) => [c.label, c.active]),
        next.timer, next.boardHeaderLeft, next.boardHeaderRight,
        next.board.map((b) => [b.rank, b.name, b.score, b.isMe]),
        next.bossText, Math.round(next.bossPct),
        next.banner, next.ammoText, Math.round(next.chargePct),
        next.frozenText, Math.round(next.frozenPct),
        next.pauseOpen, next.resultOpen, next.resultTitle,
      ]);
      if (sig !== lastSig) {
        lastSig = sig;
        setSnap(next);
      }
    }, 90);
    onCleanup(() => clearInterval(timer));
  });

  const inGame = () => !snap().loading && !snap().homeOpen && !snap().resultOpen;

  return (
    <view class="w-[960px] h-[540px] relative">
      {/* Loading Screen */}
      <Show when={snap().loading}>
        <view class="absolute inset-0 bg-[#0c1b30ee] flex flex-col items-center justify-center gap-3.5" hitPass={false}>
          <SvgIcon name="snowflake" size={32} color="#7dd3fc" />
          <text class="text-2xl font-bold text-[#f0f9ff]">Snowball Showdown</text>
          <view class="w-[260px] h-[10px] rounded-[6px] bg-[#1e3a5f] overflow-hidden">
            <view class="h-[10px] rounded-[6px] bg-[#38bdf8]" style={{ widthPct: snap().loadPct }} />
          </view>
          <text class="text-sm text-[#bae6fd]">{snap().loadLabel}</text>
        </view>
      </Show>

      {/* Home / Lobby Screen */}
      <Show when={!snap().loading && snap().homeOpen}>
        <view class="absolute inset-0 flex flex-col justify-between p-5">
          <view class="w-full flex flex-row items-center justify-between">
            <view class="w-[36px] h-[36px] rounded-[10px] bg-[#0f223cd8] border border-[#3d6799] flex items-center justify-center active:scale-95" onPress={props.onBack}>
              <text class="text-base font-bold text-white">‹</text>
            </view>
            <view class="h-[36px] px-3.5 rounded-[10px] bg-[#0f223cd8] border border-[#3d6799] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-set"))}>
              <text class="text-xs font-bold text-[#e0f2fe]">Settings</text>
            </view>
          </view>

          <view class="w-full flex items-center justify-center">
            <view class="w-[540px] rounded-[16px] bg-[#0d1f36ec] border border-[#3b6a9e] p-5 flex flex-col items-center gap-3.5" hitPass={false}>
              <view class="flex flex-row items-center gap-2.5">
                <SvgIcon name="snowflake" size={22} color="#7dd3fc" />
                <text class="text-2xl font-bold text-[#f0f9ff]">Snowball Showdown</text>
              </view>

              <view class="w-full flex flex-row items-center justify-center gap-2">
                <view class="h-[36px] px-4 rounded-[10px] bg-[#162d4d] border border-[#3b6a9e] flex items-center justify-center">
                  <text class="text-sm font-bold text-[#e0f2fe]">{snap().playerName}</text>
                </view>
                <view class="h-[36px] px-3 rounded-[10px] bg-[#1e3a5f] border border-[#60a5fa] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-dice"))}>
                  <text class="text-xs font-bold text-[#bae6fd]">Random</text>
                </view>
              </view>

              <Show when={snap().chars.length > 0}>
                <view class="w-full flex flex-row flex-wrap items-center justify-center gap-2">
                  <For each={snap().chars}>
                    {(c) => (
                      <view class={c.active ? CLS_CHAR_ACT : CLS_CHAR_IDLE} onPress={() => clickEl(c.el)}>
                        <view class="w-[10px] h-[10px] rounded-[5px] shrink-0" style={{ bg: c.dotColor }} />
                        <text class={c.active ? "text-xs font-bold text-[#082f49]" : "text-xs font-bold text-[#e0f2fe]"}>
                          {c.label}
                        </text>
                      </view>
                    )}
                  </For>
                </view>
              </Show>

              <view
                class="w-[200px] h-[48px] rounded-[12px] bg-[#f97316] border-2 border-[#fed7aa] flex items-center justify-center active:scale-95"
                onPress={() => clickEl(elById("sb-go"))}
              >
                <text class="text-lg font-bold text-[#101115]">Play</text>
              </view>
            </view>
          </view>

          <view class="h-[20px]" />
        </view>
      </Show>

      {/* In-Game HUD */}
      <Show when={inGame()}>
        {/* Top-Left Frosted Winter Scoreboard (Separated Header + Ranked Avatar Rows) */}
        <Show when={snap().board.length > 0}>
          <view class="absolute top-3 left-3 w-[206px] rounded-[12px] bg-[#0c1b30d4] border border-[#3b6696] p-2 flex flex-col gap-1">
            <view class="w-full px-1.5 pb-1 flex flex-row items-center justify-between">
              <text class="text-2xs font-bold text-[#93c5fd]">{snap().boardHeaderLeft}</text>
              <text class="text-2xs font-bold text-[#fde68a]">{snap().boardHeaderRight}</text>
            </view>
            <For each={snap().board}>
              {(row) => (
                <view
                  class={
                    row.isMe
                      ? "w-full h-[24px] rounded-[6px] bg-[#0284c7c4] border border-[#7dd3fc] px-2 flex flex-row items-center justify-between"
                      : "w-full h-[22px] rounded-[5px] bg-[#132642a8] px-2 flex flex-row items-center justify-between"
                  }
                >
                  <view class="flex flex-row items-center gap-1.5 flex-1">
                    <text class="w-[12px] text-2xs font-bold text-[#bae6fd]">{row.rank}</text>
                    <view class="w-[10px] h-[10px] rounded-[5px] shrink-0" style={{ bg: row.avatarColor }} />
                    <text class="flex-1 text-xs font-bold text-[#f0f9ff]">{row.name}</text>
                  </view>
                  <text class="text-xs font-bold text-[#fde68a]">{row.score}</text>
                </view>
              )}
            </For>
          </view>
        </Show>

        {/* Top-Center Timer + Boss Bar + Banner */}
        <view class="absolute top-3 left-[310px] w-[340px] flex flex-col items-center gap-1.5">
          <Show when={snap().timer.length > 0}>
            <view class="rounded-[14px] bg-[#0c1b30dc] border border-[#4f7eb0] px-4 py-1 flex flex-row items-center gap-2">
              <SvgIcon name="snowflake" size={14} color="#7dd3fc" />
              <text class="text-xl font-bold text-[#f0f9ff]">{snap().timer}</text>
            </view>
          </Show>
          <Show when={snap().bossText.length > 0}>
            <view class="w-[270px] rounded-[10px] bg-[#2a1219e0] border border-[#fb7185] px-3 py-1.5 flex flex-col gap-1">
              <text class="text-xs font-bold text-[#ffe4e6] text-center">{snap().bossText}</text>
              <view class="w-full h-[6px] rounded-[3px] bg-[#4c0519] overflow-hidden">
                <view class="h-[6px] rounded-[3px] bg-[#f43f5e]" style={{ widthPct: snap().bossPct }} />
              </view>
            </view>
          </Show>
          <Show when={snap().banner.length > 0}>
            <view class="rounded-[10px] bg-[#0c1b30dc] border border-[#38bdf8] px-3.5 py-1">
              <text class="text-xs font-bold text-[#bae6fd] text-center">{snap().banner}</text>
            </view>
          </Show>
        </view>

        {/* Top-Right Pause & Exit */}
        <view class="absolute top-3 right-3 flex flex-row items-center gap-2">
          <view class="w-[34px] h-[34px] rounded-[10px] bg-[#0c1b30d4] border border-[#3c6594] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-pause"))}>
            <SvgIcon name="pause" size={15} color="#f0f9ff" filled={true} />
          </view>
          <view class="h-[34px] px-3 rounded-[10px] bg-[#0c1b30d4] border border-[#3c6594] flex items-center justify-center active:scale-95" onPress={props.onBack}>
            <text class="text-xs font-bold text-[#cbd5e1]">Menu</text>
          </view>
        </view>

        {/* Native PocketJS Radial Charge Ring (around center reticle when charging!) */}
        <Show when={snap().chargePct > 2}>
          <view class="absolute top-[244px] left-[454px] w-[52px] h-[52px] flex items-center justify-center">
            <ArcRing
              size={52}
              thickness={4}
              pct={snap().chargePct}
              color={snap().chargePct >= 95 ? abgr(0xfbbf24) : abgr(0x38bdf8)}
              trackColor={abgr(0x0c1b30, 0x99)}
            />
          </view>
        </Show>

        {/* Frozen Escape Bar */}
        <Show when={snap().frozenText.length > 0}>
          <view class="absolute bottom-[96px] left-[330px] w-[300px] rounded-[12px] bg-[#0c2d48ec] border border-[#7dd3fc] p-2.5 flex flex-col items-center gap-1.5">
            <text class="text-sm font-bold text-[#e0f2fe]">{snap().frozenText}</text>
            <view class="w-full h-[8px] rounded-[4px] bg-[#164e63] overflow-hidden">
              <view class="h-[8px] rounded-[4px] bg-[#38bdf8]" style={{ widthPct: snap().frozenPct }} />
            </view>
          </view>
        </Show>

        {/* Bottom-Left Frosted Tip / Ammo Pill */}
        <Show when={snap().ammoText.length > 0}>
          <view class="absolute bottom-3.5 left-4 rounded-[12px] bg-[#0c1b30d8] border border-[#3b6696] px-3.5 py-2 flex flex-row items-center gap-2">
            <SvgIcon name="snowflake" size={15} color="#7dd3fc" />
            <text class="text-xs font-bold text-[#e0f2fe]">{snap().ammoText}</text>
          </view>
        </Show>

        {/* Bottom-Right Touch Controls */}
        <Show when={!snap().pauseOpen}>
          <view class="absolute bottom-3.5 right-4 flex flex-row items-end gap-2">
            <view class={CLS_ACT_BTN} onPress={() => pulseGameKey("KeyV")}>
              <text class="text-xs font-bold text-[#bae6fd]">View</text>
            </view>
            <view class={CLS_ACT_BTN} onPress={() => pulseGameKey("Space")}>
              <text class="text-xs font-bold text-[#fde68a]">Dodge</text>
            </view>
            <view
              class={CLS_THROW_BTN}
              onPressDown={() => dispatchGameKey("KeyJ", true)}
              onPressUp={() => dispatchGameKey("KeyJ", false)}
            >
              <text class="text-sm font-bold text-white">Throw</text>
            </view>
          </view>
        </Show>
      </Show>

      {/* Pause Modal */}
      <Show when={snap().pauseOpen}>
        <view class="absolute inset-0 bg-[#071120cc] flex items-center justify-center" hitPass={false}>
          <view class="w-[300px] rounded-[14px] bg-[#0f223cf5] border border-[#3e6a9c] p-5 flex flex-col items-center gap-2.5">
            <text class="text-xl font-bold text-white">Paused</text>
            <view class="w-full h-[42px] rounded-[10px] bg-[#38bdf8] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-resume"))}>
              <text class="text-base font-bold text-[#082f49]">Resume</text>
            </view>
            <view class="w-full h-[38px] rounded-[10px] bg-[#1e3a5f] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-restart"))}>
              <text class="text-sm font-bold text-white">Restart</text>
            </view>
            <view class="w-full h-[38px] rounded-[10px] bg-[#1e3a5f] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-home-btn") || elById("sb-quit"))}>
              <text class="text-sm font-bold text-white">Lobby</text>
            </view>
            <view class="w-full h-[36px] rounded-[10px] bg-[#132642] border border-[#365b88] flex items-center justify-center active:scale-95" onPress={props.onBack}>
              <text class="text-xs font-bold text-[#cbd5e1]">Exit to Library</text>
            </view>
          </view>
        </view>
      </Show>

      {/* Results Modal */}
      <Show when={snap().resultOpen}>
        <view class="absolute inset-0 bg-[#071120d6] flex items-center justify-center" hitPass={false}>
          <view class="w-[420px] rounded-[16px] bg-[#0f223cf8] border border-[#4e80b8] p-5 flex flex-col items-center gap-3">
            <SvgIcon name="trophy" size={28} color="#fde68a" />
            <text class="text-2xl font-bold text-[#fde68a]">{snap().resultTitle}</text>
            <Show when={snap().resultSub.length > 0}>
              <text class="text-sm text-[#e0f2fe] text-center text-wrap">{snap().resultSub}</text>
            </Show>
            <view class="w-full flex flex-row items-center gap-2.5 mt-1">
              <view class="flex-1 h-[42px] rounded-[10px] bg-[#f97316] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-again"))}>
                <text class="text-sm font-bold text-[#101115]">Play Again</text>
              </view>
              <view class="flex-1 h-[42px] rounded-[10px] bg-[#1e3a5f] flex items-center justify-center active:scale-95" onPress={() => clickEl(elById("sb-home-btn"))}>
                <text class="text-sm font-bold text-white">Lobby</text>
              </view>
            </view>
          </view>
        </view>
      </Show>
    </view>
  );
}
