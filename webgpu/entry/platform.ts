// The application runs in JavaScriptCore. Only inert UI updates cross into
// the system view. The presentation canvas always uses the native swapchain.
import { installDocument } from "../../runtime/dom/document.ts";
import { initializeRayScale } from "./lighting.ts";

declare const __native: { sys: {
  userEntry: number; mode: string; balanced: number; raySampling: string; reflectionMode: string; interactive: number; live: number;
  frames: number; frameIndex?: number; analyze?: number; analyzeAll?: number; bounces?: 1 | 2 | 3 | 4;
  profileRenderer?(renderer: object): void;
  surfaces: typeof import("../../runtime/js/shared/surfaces.ts").surfaces;
  html?: string; css?: string; documentURL?: string; platform?: string;
  documentReady(): void;
  hudFlush(now: number, reset: boolean): object | undefined;
  hudEvent(event: any): void;
  key(code: string, key: string, down: number, repeat: number, modifiers: number): void;
  pointer(type: string, x: number, y: number, button: number, buttons: number,
    dx: number, dy: number, modifiers: number): void;
} };

export const sys = __native.sys;
initializeRayScale();
sys.userEntry = 1;
if (sys.platform) Object.assign(navigator, { platform: sys.platform });
if (sys.documentURL) history.replaceState(null, "", sys.documentURL);
let update: object | undefined;
const hostDocument = document;
const dom = installDocument(sys.html ?? "<html><head></head><body></body></html>", {
  surfaces: sys.surfaces, desktop: true, post(message) { update = message; },
});
dom.doc.hasFocus = () => hostDocument.hasFocus();
dom.doc.activeElement = document.body;
if (sys.css) {
  const sheet = document.createElement("style");
  sheet.textContent = sys.css;
  document.head.appendChild(sheet);
}

// Keep the original implicit canvas available to entries which never append
// it. An explicit element keeps its own identity, listeners and parent.
const stage = document.createElement("canvas");
stage.width = Math.round(innerWidth * devicePixelRatio);
stage.height = Math.round(innerHeight * devicePixelRatio);
const query = document.querySelector.bind(document);
dom.doc.querySelector = (selector: string) => query(selector) ??
  (selector === "canvas" ? dom.primary() ?? stage : null);
Object.assign(globalThis, { __threertGpuCanvas: stage, __pocketGpuCanvas: stage });

export function bindWindow(canvas: HTMLCanvasElement | OffscreenCanvas | undefined): HTMLCanvasElement {
  // Preserve implicit adoption of a canvas appended before renderer
  // construction. A texture or HUD canvas with an existing context is ineligible.
  const available = () => Array.from(document.querySelectorAll("canvas")).find(el => !(el as any)._context);
  return dom.bindWindow(canvas ?? dom.primary() ?? available() ?? stage);
}
export const unbindWindow = dom.unbindWindow;

// focus() must reach the native control so that editing, selection and IME
// stay with the browser. A native focus notification must never echo back.
let focusRequest: HTMLElement | null | undefined;
let viewReady = false;
function focus(element: HTMLElement | null, request: boolean) {
  const before = document.activeElement;
  const after = element ?? document.body;
  if (before === after || !after.isConnected) return;
  if (request) {
    if (element) dom.track(element);
    focusRequest = element;
  }
  dom.doc.activeElement = after;
  if (before && before !== document.body) {
    before.dispatchEvent(new FocusEvent("blur", { relatedTarget: element }));
    before.dispatchEvent(new FocusEvent("focusout", { relatedTarget: element, bubbles: true }));
  }
  if (element && element === document.activeElement) {
    element.dispatchEvent(new FocusEvent("focus", { relatedTarget: before }));
    element.dispatchEvent(new FocusEvent("focusin", { relatedTarget: before, bubbles: true }));
  }
}
HTMLElement.prototype.focus = function () { focus(this, true); };
HTMLElement.prototype.blur = function () { if (document.activeElement === this) focus(null, true); };

sys.documentReady = () => {
  document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
  dom.doc.readyState = "complete";
  dispatchEvent(new Event("load"));
};

// The host pulls at UI cadence, including while the scene is idle. A newly
// loaded or recreated view always gets a full snapshot, never a late patch.
sys.hudFlush = (now, reset) => {
  update = undefined;
  if (document.activeElement && !document.activeElement.isConnected) focus(null, false);
  if (reset) {
    viewReady = true;
    dom.input({ type: "hud-ready" });
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      focusRequest = document.activeElement;
    }
  } else dom.flush(now);
  // Focusing a canvas for keyboard input must keep a canvas-only window
  // on its direct path. The first real view will request focus on reset.
  if (focusRequest !== undefined && (viewReady || update)) {
    update = Object.assign({}, update, { focus: Number(focusRequest?.getAttribute("data-trt-id") ?? 0) });
    focusRequest = undefined;
  }
  return update;
};

function flags(mask: number) {
  return { bubbles: true, cancelable: true, shiftKey: !!(mask & 1), ctrlKey: !!(mask & 2),
    altKey: !!(mask & 4), metaKey: !!(mask & 8) };
}

sys.key = (code, key, down, repeat, modifiers) => {
  const type = down ? "keydown" : "keyup";
  (document.activeElement ?? document).dispatchEvent(new KeyboardEvent(type, { ...flags(modifiers), code, key, repeat: !!repeat }));
};

function mouse(target: Element, type: string, init: PointerEventInit & WheelEventInit) {
  const { pointerId = 1, clientX = 0, clientY = 0 } = init;
  const hit = dom.captures.get(pointerId) ?? target;
  const box = hit.getBoundingClientRect();
  const fire = (event: MouseEvent) => {
    Object.assign(event, { offsetX: clientX - box.left, offsetY: clientY - box.top });
    return hit.dispatchEvent(event);
  };
  if (type === "wheel") return fire(new WheelEvent(type, init));
  if (!type.startsWith("pointer")) return fire(new MouseEvent(type, init));
  const allowed = fire(new PointerEvent(type, init));
  if (type === "pointerup" || type === "pointercancel") dom.captures.delete(pointerId);
  if (allowed && type !== "pointercancel" && init.pointerType === "mouse") {
    fire(new MouseEvent(type.replace("pointer", "mouse"), init));
  }
}

// winit handles direct canvas windows and the native smoke test. A visible
// WebView supplies the actual CSS hit, native click and form events instead.
sys.pointer = (type, x, y, button, buttons, dx, dy, modifiers) => {
  const canvas = dom.primary() ?? stage;
  const init = { ...flags(modifiers), button, buttons, clientX: x, clientY: y, view: window,
    pointerId: 1, pointerType: "mouse", isPrimary: true };
  mouse(canvas, type, { ...init, movementX: dx, movementY: dy, deltaX: dx, deltaY: dy });
  if (type === "pointerup") mouse(canvas, button === 0 ? "click" : button === 2 ? "contextmenu" : "auxclick", init);
};

sys.hudEvent = e => {
  if (dom.input(e)) return;
  const node = dom.target(e.target, e.node);
  if ((e.target || e.node) && !node?.isConnected) return;
  if (e.type === "pointer") {
    mouse(node ?? dom.primary() ?? stage, e.event, { ...e.init, view: window, bubbles: true, cancelable: true });
  } else if (e.type === "key") {
    (node ?? document).dispatchEvent(new KeyboardEvent(e.event, { ...e.init, bubbles: true, cancelable: true }));
  } else if (e.type === "composition" && node) {
    node.dispatchEvent(new CompositionEvent(e.event, { data: e.data, bubbles: true }));
  } else if (e.type === "focus" && node) {
    if (e.focused) focus(node, false);
    else if (node === document.activeElement) focus(null, false);
  } else if (e.type === "blur") {
    dom.captures.clear();
    if (document.hasFocus()) dispatchEvent(new Event("blur"));
  } else if (e.type === "focus" && e.window && !document.hasFocus()) {
    dispatchEvent(new Event("focus"));
  }
};
