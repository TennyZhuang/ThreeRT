// Which page element a point lands on when the WebView cannot say: the game
// menu's touchpad points at the page from another screen (companion.ts), and
// a touch can start where the HUD has no tracked node. The HUD WebView
// measures every tracked node and reports the ones a point at their centre
// does not reach (hud.ts), because something covers them or CSS turns their
// pointer events off.

/** Elements a press activates by what they are. */
export const INTERACTIVE = 'button,input,select,textarea,a,label,[role=button],[data-action],[tabindex]';

/** Listening for one of these makes any element a press target: a div with onclick is a button. */
export const PRESS_EVENTS = new Set(['click', 'dblclick', 'contextmenu', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend']);

export interface Box { left: number; top: number; right: number; bottom: number }

/** True when `a` paints above `b` by document order: a descendant above its ancestor, a later element above an earlier one. */
function above(a: any, b: any): boolean {
  if (b.contains?.(a)) return true;
  if (a.contains?.(b)) return false;
  return !!(b.compareDocumentPosition?.(a) & 4);
}

/**
 * The topmost press target under (x, y), or undefined. `pressable` marks
 * elements with press listeners (dom.ts); `covered` holds what the HUD found
 * hidden under something else.
 */
export function pick(elements: Iterable<any>, boxOf: (el: any) => Box | undefined, x: number, y: number,
  covered: { has(el: any): boolean } = new Set()): any {
  let best: any;
  for (const el of elements) {
    const b = boxOf(el);
    if (!b || x < b.left || x >= b.right || y < b.top || y >= b.bottom) continue;
    if (!el.isConnected || covered.has(el) || el.style?.pointerEvents === 'none') continue;
    if (!el.__trtPress && !el.matches?.(INTERACTIVE)) continue;
    if (!best || above(el, best)) best = el;
  }
  return best;
}
