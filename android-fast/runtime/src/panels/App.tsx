// Root PocketJS Solid JSX + Tailwind Application Host.
// Switches cleanly between the Handheld Library Launcher and each game's native Solid JSX panel.

import { Match, Show, Switch, createSignal } from "solid-js";
import { BullPanel } from "./BullPanel";
import { CandyPanel } from "./CandyPanel";
import { DerbyPanel } from "./DerbyPanel";
import { EntPanel } from "./EntPanel";
import { Launcher, type LauncherHandle } from "./Launcher";
import { SnowballPanel } from "./SnowballPanel";
import type { LaunchRequest } from "./dom_bridge";

export interface AppController {
  setActiveGame: (gameId: string | null, showPerf?: boolean) => void;
  setPerfText: (text: string) => void;
  setStatus: (msg: string) => void;
  handleLauncherInput: (ev: any) => void;
}

export function createAppRoot(
  onLaunch: (req: LaunchRequest) => void,
  onBack: () => void,
): { Component: () => any; ctrl: AppController } {
  const [activeGame, setActiveGameSig] = createSignal<string | null>(null);
  const [showPerf, setShowPerf] = createSignal(false);
  const [perfText, setPerfText] = createSignal("");
  const [statusMessage, setStatusMessage] = createSignal("");
  let launcherHandle: LauncherHandle | null = null;

  const ctrl: AppController = {
    setActiveGame(gameId: string | null, perf = false) {
      setShowPerf(perf);
      setPerfText("");
      setActiveGameSig(gameId);
    },
    setPerfText(text: string) {
      if (showPerf()) setPerfText(text);
    },
    setStatus(msg: string) {
      setStatusMessage(msg);
    },
    handleLauncherInput(ev: any) {
      launcherHandle?.handleInput(ev);
    },
  };

  const Component = () => (
    <view class="w-[960px] h-[540px] relative">
      <Switch
        fallback={
          <Launcher
            statusMessage={statusMessage}
            onLaunch={onLaunch}
            onRegisterInput={(h) => {
              launcherHandle = h;
            }}
          />
        }
      >
        <Match when={activeGame() === "candy"}>
          <CandyPanel onBack={onBack} />
        </Match>
        <Match when={activeGame() === "derby"}>
          <DerbyPanel onBack={onBack} />
        </Match>
        <Match when={activeGame() === "snowball"}>
          <SnowballPanel onBack={onBack} />
        </Match>
        <Match when={activeGame() === "ent"}>
          <EntPanel onBack={onBack} />
        </Match>
        <Match when={activeGame() === "bull"}>
          <BullPanel onBack={onBack} />
        </Match>
      </Switch>

      {/* Subtle benchmark-only FPS pill (bottom-center-top-left non-blocking, hidden in normal play) */}
      <Show when={showPerf() && activeGame() !== null && perfText().length > 0}>
        <view class="absolute bottom-1.5 left-[410px] w-[140px] h-[20px] rounded-[6px] bg-[#090c12c8] border border-[#334155] flex items-center justify-center">
          <text class="text-xs font-mono text-[#86efac] text-center">{perfText()}</text>
        </view>
      </Show>
    </view>
  );

  return { Component, ctrl };
}
