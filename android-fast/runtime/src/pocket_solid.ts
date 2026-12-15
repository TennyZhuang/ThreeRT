// Real SolidJS Universal Renderer targeting native Rust pocketjs-core (__pocket.*).
// All Tailwind `class="..."` strings are compiled at build time by PocketJS's
// framework/compiler/tailwind.ts into binary `styles.bin` -> loaded once into Rust!

import { createRenderer } from "solid-js/universal";
import { STYLES_BIN, STYLE_IDS } from "./styles_baked";

export const PK_PROP = {
  WIDTH: 1, HEIGHT: 2, MIN_W: 3, MIN_H: 4, MAX_W: 5, MAX_H: 6,
  PADDING_T: 8, PADDING_R: 9, PADDING_B: 10, PADDING_L: 11,
  MARGIN_T: 12, MARGIN_R: 13, MARGIN_B: 14, MARGIN_L: 15,
  GAP: 16, FLEX_DIR: 17, JUSTIFY: 18, ALIGN: 19, GROW: 20, SHRINK: 21, BASIS: 22, FLEX_WRAP: 23,
  POS_TYPE: 24, INSET_T: 25, INSET_R: 26, INSET_B: 27, INSET_L: 28,
  DISPLAY: 29, OVERFLOW: 30, Z_INDEX: 31, HIT_PASS: 32,
  BG_COLOR: 64, GRAD_FROM: 65, GRAD_TO: 66, GRAD_DIR: 67, RADIUS: 68, OPACITY: 69,
  BORDER_COLOR: 70, BORDER_WIDTH: 71, SHADOW: 72,
  TEXT_COLOR: 96, FONT_SLOT: 97, TEXT_ALIGN: 98, LINE_HEIGHT: 99, TRACKING: 100, TEXT_WRAP: 101,
  TRANSLATE_X: 128, TRANSLATE_Y: 129, SCALE: 130, ROTATE: 131,
  ORIGIN_X: 134, ORIGIN_Y: 135,
  ARC_START: 140, ARC_SWEEP: 141, ARC_WIDTH: 142,
} as const;

export function abgr(rgb: number, alpha = 0xff): number {
  return (((alpha & 0xff) << 24) | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >>> 16) & 0xff)) >>> 0;
}

/** Identity helper so `build_runtime.ts` extracts and bakes any Tailwind class literal stored in constants. */
export function tw(cls: string): string {
  return cls;
}

export interface PocketNode {
  id: number;
  kind: "view" | "text" | "image" | "textleaf";
  parent: PocketNode | null;
  children: PocketNode[];
  textValue: string;
  onPress?: () => void;
  onPressDown?: () => void;
  onPressUp?: () => void;
  onDrag?: (normX: number, normY: number, phase: "down" | "move" | "up") => void;
  onScrollDelta?: (dy: number) => void;
  explicitHitPass?: boolean;
  blockTouch?: boolean;
  lastStyle?: Record<string, any>;
}

const nodeById = new Map<number, PocketNode>();
let stylesLoaded = false;

export function ensurePocketStylesLoaded() {
  if (!stylesLoaded && STYLES_BIN.length > 0) {
    const ok = __pocket.loadStyles(STYLES_BIN);
    if (!ok) __native.log(2, "[pocket_solid] loadStyles failed!");
    stylesLoaded = true;
  }
}

export function resetPocketSolidTree() {
  nodeById.clear();
  pressedNode = null;
  draggingNode = null;
  scrollTarget = null;
  scrollingActive = false;
  __pocket.reset();
  __pocket.setViewport(960, 540);
  stylesLoaded = false;
  ensurePocketStylesLoaded();
}

function syncTextParent(node: PocketNode) {
  if (node.kind !== "text") return;
  let s = "";
  for (const ch of node.children) {
    if (ch.kind === "textleaf") s += ch.textValue;
  }
  if (node.textValue !== s) {
    node.textValue = s;
    __pocket.setText(node.id, s);
  }
}

function isInteractive(node: PocketNode): boolean {
  return !!(node.onPress || node.onPressDown || node.onPressUp || node.onDrag || node.onScrollDelta || node.blockTouch);
}

function updateHitPass(node: PocketNode) {
  if (node.explicitHitPass) {
    __pocket.setProp(node.id, PK_PROP.HIT_PASS, node.blockTouch ? 0 : 1);
  } else {
    __pocket.setProp(node.id, PK_PROP.HIT_PASS, isInteractive(node) ? 0 : 1);
  }
}

function applyDynamicStyle(id: number, st: Record<string, any> | undefined) {
  if (!st || typeof st !== "object") return;
  if (st.width !== undefined) __pocket.setProp(id, PK_PROP.WIDTH, st.width);
  if (st.widthPct !== undefined) {
    const p = Math.max(0, Math.min(100, Number(st.widthPct) || 0)) / 100;
    __pocket.setProp(id, PK_PROP.WIDTH, p <= 0 ? 0 : -p);
  }
  if (st.height !== undefined) __pocket.setProp(id, PK_PROP.HEIGHT, st.height);
  if (st.heightPct !== undefined) {
    const p = Math.max(0, Math.min(100, Number(st.heightPct) || 0)) / 100;
    __pocket.setProp(id, PK_PROP.HEIGHT, p <= 0 ? 0 : -p);
  }
  if (st.minWidth !== undefined) __pocket.setProp(id, PK_PROP.MIN_W, st.minWidth);
  if (st.maxWidth !== undefined) __pocket.setProp(id, PK_PROP.MAX_W, st.maxWidth);
  if (st.maxHeight !== undefined) __pocket.setProp(id, PK_PROP.MAX_H, st.maxHeight);
  if (st.left !== undefined) { __pocket.setProp(id, PK_PROP.POS_TYPE, 1); __pocket.setProp(id, PK_PROP.INSET_L, st.left); }
  if (st.top !== undefined) { __pocket.setProp(id, PK_PROP.POS_TYPE, 1); __pocket.setProp(id, PK_PROP.INSET_T, st.top); }
  if (st.right !== undefined) { __pocket.setProp(id, PK_PROP.POS_TYPE, 1); __pocket.setProp(id, PK_PROP.INSET_R, st.right); }
  if (st.bottom !== undefined) { __pocket.setProp(id, PK_PROP.POS_TYPE, 1); __pocket.setProp(id, PK_PROP.INSET_B, st.bottom); }
  if (st.opacity !== undefined) __pocket.setProp(id, PK_PROP.OPACITY, st.opacity);
  if (st.bg !== undefined) __pocket.setProp(id, PK_PROP.BG_COLOR, st.bg);
  if (st.borderColor !== undefined) __pocket.setProp(id, PK_PROP.BORDER_COLOR, st.borderColor);
  if (st.borderWidth !== undefined) __pocket.setProp(id, PK_PROP.BORDER_WIDTH, st.borderWidth);
  if (st.radius !== undefined) __pocket.setProp(id, PK_PROP.RADIUS, st.radius);
  if (st.color !== undefined) __pocket.setProp(id, PK_PROP.TEXT_COLOR, st.color);
  if (st.lineHeight !== undefined) __pocket.setProp(id, PK_PROP.LINE_HEIGHT, st.lineHeight);
  if (st.translateX !== undefined) __pocket.setProp(id, PK_PROP.TRANSLATE_X, st.translateX);
  if (st.translateY !== undefined) __pocket.setProp(id, PK_PROP.TRANSLATE_Y, st.translateY);
  if (st.scale !== undefined) __pocket.setProp(id, PK_PROP.SCALE, st.scale);
  if (st.rotate !== undefined) __pocket.setProp(id, PK_PROP.ROTATE, st.rotate);
  if (st.originX !== undefined) __pocket.setProp(id, PK_PROP.ORIGIN_X, st.originX);
  if (st.originY !== undefined) __pocket.setProp(id, PK_PROP.ORIGIN_Y, st.originY);
  if (st.arcStart !== undefined) __pocket.setProp(id, PK_PROP.ARC_START, st.arcStart);
  if (st.arcSweep !== undefined) __pocket.setProp(id, PK_PROP.ARC_SWEEP, st.arcSweep);
  if (st.arcWidth !== undefined) __pocket.setProp(id, PK_PROP.ARC_WIDTH, st.arcWidth);
  if (st.zIndex !== undefined) __pocket.setProp(id, PK_PROP.Z_INDEX, st.zIndex);
  if (st.display !== undefined) __pocket.setProp(id, PK_PROP.DISPLAY, st.display);
}

const renderer = createRenderer<PocketNode>({
  createElement(type: string): PocketNode {
    ensurePocketStylesLoaded();
    const kind = type === "Text" || type === "text" ? "text" : type === "Image" || type === "image" ? "image" : "view";
    const typeCode = kind === "text" ? 1 : kind === "image" ? 2 : 0;
    const id = __pocket.createNode(typeCode);
    const node: PocketNode = { id, kind, parent: null, children: [], textValue: "" };
    nodeById.set(id, node);
    __pocket.setProp(id, PK_PROP.HIT_PASS, 1);
    return node;
  },
  createTextNode(value: string): PocketNode {
    return { id: 0, kind: "textleaf", parent: null, children: [], textValue: String(value ?? "") };
  },
  replaceText(node: PocketNode, value: string) {
    node.textValue = String(value ?? "");
    if (node.parent) syncTextParent(node.parent);
  },
  isTextNode(node: PocketNode): boolean {
    return node.kind === "textleaf";
  },
  setProperty(node: PocketNode, name: string, value: any) {
    if (node.kind === "textleaf") return;
    if (name === "class" || name === "className") {
      const cls = typeof value === "string" ? value.trim() : "";
      const sid = cls ? (STYLE_IDS[cls] ?? -1) : -1;
      if (cls && sid < 0) {
        __native.log(1, `[pocket_solid] unbaked class: "${cls}"`);
      }
      __pocket.setStyle(node.id, sid);
      if (node.lastStyle) applyDynamicStyle(node.id, node.lastStyle);
      updateHitPass(node);
      return;
    }
    if (name === "onPress") {
      node.onPress = typeof value === "function" ? value : undefined;
      updateHitPass(node);
      return;
    }
    if (name === "onPressDown") {
      node.onPressDown = typeof value === "function" ? value : undefined;
      updateHitPass(node);
      return;
    }
    if (name === "onPressUp") {
      node.onPressUp = typeof value === "function" ? value : undefined;
      updateHitPass(node);
      return;
    }
    if (name === "onDrag") {
      node.onDrag = typeof value === "function" ? value : undefined;
      updateHitPass(node);
      return;
    }
    if (name === "onScrollDelta") {
      node.onScrollDelta = typeof value === "function" ? value : undefined;
      updateHitPass(node);
      return;
    }
    if (name === "hitPass") {
      node.explicitHitPass = true;
      node.blockTouch = !value;
      updateHitPass(node);
      return;
    }
    if (name === "src" && node.kind === "image") {
      __pocket.setImage(node.id, typeof value === "number" ? value : -1);
      return;
    }
    if (name === "style") {
      node.lastStyle = value && typeof value === "object" ? value : undefined;
      applyDynamicStyle(node.id, node.lastStyle);
      return;
    }
    if (name === "wrap" && node.kind === "text") {
      __pocket.setProp(node.id, PK_PROP.TEXT_WRAP, value ? 1 : 0);
      return;
    }
    if (name === "text" && node.kind === "text") {
      const s = String(value ?? "");
      node.textValue = s;
      __pocket.setText(node.id, s);
      return;
    }
  },
  insertNode(parent: PocketNode, node: PocketNode, anchor?: PocketNode) {
    if (node.parent) {
      const idx = node.parent.children.indexOf(node);
      if (idx >= 0) node.parent.children.splice(idx, 1);
    }
    node.parent = parent;
    const aIdx = anchor ? parent.children.indexOf(anchor) : -1;
    if (aIdx >= 0) parent.children.splice(aIdx, 0, node);
    else parent.children.push(node);

    if (node.kind === "textleaf") {
      syncTextParent(parent);
      return;
    }
    let anchorId = 0;
    if (aIdx >= 0) {
      for (let i = aIdx + 1; i < parent.children.length; i++) {
        if (parent.children[i].id > 0) {
          anchorId = parent.children[i].id;
          break;
        }
      }
    }
    __pocket.insertBefore(parent.id, node.id, anchorId);
  },
  removeNode(parent: PocketNode, node: PocketNode) {
    const idx = parent.children.indexOf(node);
    if (idx >= 0) parent.children.splice(idx, 1);
    node.parent = null;
    if (node.kind === "textleaf") {
      syncTextParent(parent);
      return;
    }
    if (pressedNode === node) pressedNode = null;
    if (draggingNode === node) draggingNode = null;
    if (scrollTarget === node) scrollTarget = null;
    cleanupSubtree(node);
    __pocket.removeChild(parent.id, node.id);
    __pocket.destroyNode(node.id);
  },
  getParentNode(node: PocketNode): PocketNode | undefined {
    return node.parent ?? undefined;
  },
  getFirstChild(node: PocketNode): PocketNode | undefined {
    return node.children[0];
  },
  getNextSibling(node: PocketNode): PocketNode | undefined {
    if (!node.parent) return undefined;
    const i = node.parent.children.indexOf(node);
    return i >= 0 ? node.parent.children[i + 1] : undefined;
  },
});

function cleanupSubtree(node: PocketNode) {
  if (node.id > 0) nodeById.delete(node.id);
  for (const ch of node.children) cleanupSubtree(ch);
}

export const {
  render,
  effect,
  memo,
  createComponent,
  createElement,
  createTextNode,
  insertNode,
  setProp,
  insert,
  spread,
  mergeProps,
  use,
} = renderer;

export const rootPocketNode: PocketNode = {
  id: 1, // pocket_spec::ROOT_ID
  kind: "view",
  parent: null,
  children: [],
  textValue: "",
};

let activeDispose: (() => void) | null = null;

export function mountSolidPanel(fn: () => any) {
  unmountSolidPanel();
  resetPocketSolidTree();
  activeDispose = render(fn, rootPocketNode);
}

export function unmountSolidPanel() {
  if (activeDispose) {
    try { activeDispose(); } catch {}
    activeDispose = null;
  }
  rootPocketNode.children.length = 0;
  nodeById.clear();
  pressedNode = null;
  draggingNode = null;
  scrollTarget = null;
  scrollingActive = false;
  __pocket.reset();
}

// ---------------------------------------------------------------------------
// Touch / Drag / Scroll / Active-State Routing via PocketJS Native hitTest
// ---------------------------------------------------------------------------
let pressedNode: PocketNode | null = null;
let draggingNode: PocketNode | null = null;
let scrollTarget: PocketNode | null = null;
let scrollingActive = false;
let touchDownY = 0;
let lastTouchY = 0;

function findHandlerNode(startId: number): PocketNode | null {
  let cur: PocketNode | null = nodeById.get(startId) ?? null;
  while (cur) {
    if (cur.onPress || cur.onPressDown || cur.onPressUp || cur.onDrag || cur.blockTouch) return cur;
    cur = cur.parent;
  }
  return null;
}

function findScrollAncestor(startId: number): PocketNode | null {
  let cur: PocketNode | null = nodeById.get(startId) ?? null;
  while (cur) {
    if (cur.onScrollDelta) return cur;
    cur = cur.parent;
  }
  return null;
}

function dispatchDrag(node: PocketNode, lx: number, ly: number, phase: "down" | "move" | "up") {
  if (!node.onDrag) return;
  const [x, y, w, h] = __pocket.layoutOf(node.id);
  const nx = w > 0.5 ? Math.max(0, Math.min(1, (lx - x) / w)) : 0;
  const ny = h > 0.5 ? Math.max(0, Math.min(1, (ly - y) / h)) : 0;
  node.onDrag(nx, ny, phase);
}

export function handlePocketSolidTouch(ev: { a: string; x: number; y: number }): boolean {
  const lx = ev.x * 960;
  const ly = ev.y * 540;

  if (ev.a === "move") {
    if (draggingNode) {
      dispatchDrag(draggingNode, lx, ly, "move");
      return true;
    }
    if (scrollTarget) {
      const dy = ly - lastTouchY;
      lastTouchY = ly;
      if (!scrollingActive && Math.abs(ly - touchDownY) > 6) {
        scrollingActive = true;
        if (pressedNode) {
          __pocket.setActive(pressedNode.id, false);
          if (pressedNode.onPressUp) pressedNode.onPressUp();
          pressedNode = null;
        }
      }
      if (scrollingActive) {
        scrollTarget.onScrollDelta?.(dy);
        return true;
      }
    }
    return !!pressedNode;
  }

  if (ev.a === "up") {
    if (draggingNode) {
      dispatchDrag(draggingNode, lx, ly, "up");
      __pocket.setActive(draggingNode.id, false);
      draggingNode = null;
      scrollTarget = null;
      scrollingActive = false;
      return true;
    }
    const wasScroll = scrollingActive;
    scrollTarget = null;
    scrollingActive = false;

    const was = pressedNode;
    pressedNode = null;
    if (was) {
      __pocket.setActive(was.id, false);
      if (was.onPressUp) was.onPressUp();
      if (!wasScroll && was.onPress) {
        const hitId = __pocket.hitTest(lx, ly);
        const hit = findHandlerNode(hitId);
        if (hit === was) was.onPress();
      }
      return true;
    }
    return wasScroll;
  }

  // ev.a === "down"
  const hitId = __pocket.hitTest(lx, ly);
  if (!hitId) return false;
  scrollTarget = findScrollAncestor(hitId);
  scrollingActive = false;
  touchDownY = ly;
  lastTouchY = ly;

  const target = findHandlerNode(hitId);
  if (!target && !scrollTarget) return false;

  if (target?.onDrag) {
    draggingNode = target;
    __pocket.setActive(target.id, true);
    dispatchDrag(target, lx, ly, "down");
    return true;
  }
  if (target && (target.onPress || target.onPressDown || target.onPressUp)) {
    pressedNode = target;
    __pocket.setActive(target.id, true);
    if (target.onPressDown) target.onPressDown();
    return true;
  }
  return !!(target?.blockTouch || scrollTarget);
}

// TypeScript JSX intrinsic elements for <view>, <text>, <image>
declare global {
  namespace JSX {
    interface PocketProps {
      class?: string;
      style?: Record<string, any>;
      ref?: (node: PocketNode) => void;
      onPress?: () => void;
      onPressDown?: () => void;
      onPressUp?: () => void;
      onDrag?: (normX: number, normY: number, phase: "down" | "move" | "up") => void;
      onScrollDelta?: (dy: number) => void;
      hitPass?: boolean;
      children?: any;
    }
    interface IntrinsicElements {
      view: PocketProps;
      text: PocketProps & { wrap?: boolean; text?: string };
      image: PocketProps & { src?: number };
    }
  }
}
