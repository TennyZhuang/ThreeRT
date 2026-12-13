import { Controller, type Game, type PadEvent } from "./controls.ts";
import { Trial, type TrialStatus } from "./trial.ts";

type Host = typeof globalThis & {
  __boot?: { game?: Game };
  __pad?: (event: PadEvent) => void;
  __trial?: TrialStatus;
  __startTrial?: () => TrialStatus;
  __stopTrial?: () => void;
  __disposePad?: () => void;
};

export function installPad(host: Host, game: Game) {
  host.__disposePad?.();
  const pad = new Controller(game);
  const trial = new Trial(pad);
  const stop = () => trial.stop("Stopped");
  const dispose = () => {
    stop();
    host.removeEventListener("blur", stop);
    host.removeEventListener("pagehide", dispose);
    delete host.__disposePad;
    delete host.__startTrial;
    delete host.__stopTrial;
    delete host.__pad;
  };
  host.__pad = e => {
    if (trial.running) {
      if (e.type === "button" && !e.down) return;
      if (e.type === "axis" && Math.max(Math.abs(e.lx), Math.abs(e.ly), Math.abs(e.rx), Math.abs(e.ry)) < .2) return;
      trial.stop("Manual input");
    }
    pad.input(e);
  };
  host.__trial = trial.status;
  host.__startTrial = () => trial.start();
  host.__stopTrial = stop;
  host.__disposePad = dispose;
  host.addEventListener("blur", stop);
  host.addEventListener("pagehide", dispose);
}

const host = globalThis as Host;
if (host.__boot?.game?.controls) installPad(host, host.__boot.game);
