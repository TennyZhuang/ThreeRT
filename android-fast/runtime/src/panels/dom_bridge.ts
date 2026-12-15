// Lightweight read-only DOM snapshot & action bridge for Solid JSX + Tailwind panels.
// Zero CSS layout engine, zero DOM-to-UI mirroring: each game's PocketJS Solid JSX panel
// reads only the semantic state it needs at ~12 Hz and invokes real game element actions.

import type { GameSpec } from "../catalog";
import { docBody, docObj, winObj } from "../dom";

export type QualityMode = "auto" | "performance" | "detail";
export const QUALITIES: QualityMode[] = ["auto", "performance", "detail"];
export const QUALITY_LABELS: Record<QualityMode, string> = {
  auto: "Auto",
  performance: "Performance",
  detail: "Detail",
};
export const QUALITY_DESC: Record<QualityMode, string> = {
  auto: "Adapts internal resolution up to the target height to stay near 60 fps.",
  performance: "Lightweight LOD preset at fixed height for maximum frame headroom.",
  detail: "Higher mesh detail and full PBR shading at the selected height.",
};
export const RESOLUTIONS = [540, 720, 900, 1080];

export interface LaunchRequest {
  game: GameSpec;
  quality: QualityMode;
  resolution: number;
  benchmark: boolean;
}

export function isElVisible(el: any): boolean {
  if (!el) return false;
  let cur = el;
  while (cur && cur.tagName) {
    if (cur.hidden) return false;
    const st = cur.style;
    if (st) {
      if (st.display === "none" || st.visibility === "hidden") return false;
      if (st.opacity === "0" || st.opacity === 0) return false;
    }
    const cls = cur.classList;
    if (cls && (cls.contains("hidden") || cls.contains("is-hidden") || cls.contains("gone") || cls.contains("done"))) {
      return false;
    }
    cur = cur.parentNode;
  }
  return true;
}

export function elText(el: any): string {
  if (!el) return "";
  return String(el.textContent || "").replace(/\s+/g, " ").trim();
}

export function elById(id: string): any {
  return docObj?.getElementById(id) ?? null;
}

export function qAll(selector: string, root: any = docBody): any[] {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  try {
    return root.querySelectorAll(selector) || [];
  } catch {
    return [];
  }
}

export function qOne(selector: string, root: any = docBody): any {
  const list = qAll(selector, root);
  return list.length > 0 ? list[0] : null;
}

export function parseCssPercent(val: any): number {
  if (typeof val === "number") return Math.max(0, Math.min(100, val));
  const s = String(val || "").trim();
  if (!s) return 0;
  if (s.endsWith("%")) {
    const n = parseFloat(s);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
  }
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return 0;
  return n <= 1.001 ? Math.max(0, Math.min(100, n * 100)) : Math.max(0, Math.min(100, n));
}

export function getLoadingProgress(): { visible: boolean; pct: number; label: string } {
  const el = elById("loading");
  if (!el || !isElVisible(el)) return { visible: false, pct: 100, label: "" };
  const fill = elById("load-fill");
  let pct = 0;
  if (fill && fill.style?.width) {
    pct = parseCssPercent(fill.style.width);
  } else {
    const prog = el.style?.getPropertyValue?.("--progress") || el.style?.["--progress"] || "";
    if (prog !== "") pct = parseCssPercent(prog);
  }
  const lt = elById("load-text") || qOne("p", el);
  const label = elText(lt) || "Loading...";
  return { visible: true, pct: Math.max(5, Math.min(100, pct || 25)), label };
}

export function clickEl(el: any) {
  if (!el) return;
  try {
    el.click?.();
  } catch (e) {
    __native.log(1, `[panel click] ${e}`);
  }
}

export function toggleCheckboxEl(el: any) {
  if (!el) return;
  try {
    el.checked = !el.checked;
    el.dispatchEvent?.({ type: "input", bubbles: true, target: el });
    el.dispatchEvent?.({ type: "change", bubbles: true, target: el });
  } catch (e) {
    __native.log(1, `[panel checkbox] ${e}`);
  }
}

export function setRangeEl(el: any, norm01: number) {
  if (!el) return;
  try {
    const min = parseFloat(el.min ?? el.getAttribute?.("min") ?? "0") || 0;
    const max = parseFloat(el.max ?? el.getAttribute?.("max") ?? "1") || 1;
    const step = parseFloat(el.step ?? el.getAttribute?.("step") ?? "0.01") || 0.01;
    let val = min + Math.max(0, Math.min(1, norm01)) * (max - min);
    if (step > 0) val = Math.round(val / step) * step;
    val = Math.max(min, Math.min(max, val));
    el.value = String(Number(val.toFixed(4)));
    el.dispatchEvent?.({ type: "input", bubbles: true, target: el });
    el.dispatchEvent?.({ type: "change", bubbles: true, target: el });
  } catch (e) {
    __native.log(1, `[panel range] ${e}`);
  }
}

export function getRangeNorm(el: any): number {
  if (!el) return 1;
  const min = parseFloat(el.min ?? el.getAttribute?.("min") ?? "0") || 0;
  const max = parseFloat(el.max ?? el.getAttribute?.("max") ?? "1") || 1;
  const val = parseFloat(el.value ?? el.getAttribute?.("value") ?? String(max));
  if (!Number.isFinite(val) || max <= min) return 1;
  return Math.max(0, Math.min(1, (val - min) / (max - min)));
}

export function dispatchGameKey(code: string, down: boolean) {
  const key = code.startsWith("Key") ? code.slice(3).toLowerCase() : code === "Space" ? " " : code;
  const ev = new (globalThis as any).KeyboardEvent(down ? "keydown" : "keyup", { key, code, bubbles: true });
  winObj.dispatchEvent(ev);
  docObj.dispatchEvent(ev);
}

export function pulseGameKey(code: string, holdMs = 90) {
  dispatchGameKey(code, true);
  setTimeout(() => dispatchGameKey(code, false), holdMs);
}
