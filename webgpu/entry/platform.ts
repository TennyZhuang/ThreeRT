// Native single-canvas environment, installed before application imports.
import { initializeRayScale } from "./lighting.ts";

interface NativeCanvas extends HTMLCanvasElement {
  _attachWindow(): void;
}
declare const __threertGpuCanvas: NativeCanvas;
declare const __native: { sys: {
  userEntry: number; mode: string; balanced: number; raySampling: string; reflectionMode: string; interactive: number; live: number;
  frames: number; frameIndex?: number; analyze?: number; analyzeAll?: number; bounces?: 1 | 2 | 3 | 4;
  profileRenderer?(renderer: object): void;
  key(code: string, key: string, down: number, repeat: number, modifiers: number): void;
  pointer(type: string, x: number, y: number, button: number, buttons: number,
    dx: number, dy: number, modifiers: number): void;
} };

export const sys = __native.sys;
initializeRayScale();
sys.userEntry = 1;
function flags(mask: number) {
  return { bubbles: true, cancelable: true, shiftKey: !!(mask & 1), ctrlKey: !!(mask & 2),
    altKey: !!(mask & 4), metaKey: !!(mask & 8) };
}

sys.key = (code, key, down, repeat, modifiers) => {
  const type = down ? "keydown" : "keyup";
  document.dispatchEvent(new KeyboardEvent(type, { ...flags(modifiers), code, key, repeat: !!repeat }));
};

sys.pointer = (type, x, y, button, buttons, dx, dy, modifiers) => {
  const canvas = primary;
  const init = { ...flags(modifiers), button, buttons, clientX: x, clientY: y, view: window };
  const fire = (event: MouseEvent) => {
    Object.assign(event, { offsetX: x, offsetY: y });
    return canvas.dispatchEvent(event);
  };
  if (type === "wheel") {
    fire(new WheelEvent(type, { ...init, deltaX: dx, deltaY: dy }));
    return;
  }
  const move = { ...init, movementX: dx, movementY: dy };
  const allowed = fire(new PointerEvent(type, { ...move, pointerId: 1, pointerType: "mouse", isPrimary: true }));
  if (!buttons && (type === "pointerup" || type === "pointercancel")) canvas.releasePointerCapture(1);
  if (!allowed || type === "pointercancel") return;
  fire(new MouseEvent(type.replace("pointer", "mouse"), move));
  if (type === "pointerup") fire(new MouseEvent(button === 0 ? "click" : button === 2 ? "contextmenu" : "auxclick", init));
};

const Canvas = __threertGpuCanvas.constructor as new (windowSurface: boolean) => NativeCanvas;
let primary = __threertGpuCanvas;
let bound: NativeCanvas | undefined;
export function bindWindow(canvas: HTMLCanvasElement | OffscreenCanvas | undefined) {
  const output = canvas ?? primary;
  if (!(output instanceof Canvas)) throw new Error("Provide a window canvas from document.createElement('canvas') or omit canvas");
  if (bound && bound !== output) throw new Error("The native window supports one active presentation canvas");
  output._attachWindow();
  primary = bound = output;
  return output;
}
export function unbindWindow(canvas: unknown) {
  if (canvas === bound) bound = undefined;
}

// Preserve the application canvas and the handlers installed on it before
// renderer construction. Texture canvases keep their own 2D/GPU contexts.
const create = document.createElement.bind(document);
const append = (node: unknown) => {
  if (!(node instanceof Canvas)) throw new Error("The native window displays one WebGPU canvas");
  if (bound && bound !== node) throw new Error("Only the active presentation canvas can be attached");
  primary = node;
  return node;
};
if (!document.body) {
  Object.assign(globalThis, { HTMLCanvasElement: Canvas });
  Object.assign(document, {
    body: { appendChild: append, append },
    createElement(tag: string) {
      return tag.toLowerCase() === "canvas" ? new Canvas(false) : create(tag);
    },
    getElementById(id: string) { return id && primary.id === id ? primary : null; },
    querySelector(selector: string) {
      if (selector === "canvas") return primary;
      return selector.startsWith("#") ? document.getElementById(selector.slice(1)) : null;
    },
  });
}
