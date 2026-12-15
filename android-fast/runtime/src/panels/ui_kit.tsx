// Reusable PocketJS UI Kit Primitives built on upgraded pocketjs-core capabilities:
// - <ScrollView>: Native touch-scrollable overflow-hidden container with live scrollbar thumb
// - <SvgIcon>: Cached vector SVG/Canvas2D icon texture (0ms/frame after first rasterize)
// - <ArcRing>: Native PocketJS arc-start/arc-sweep/arc-width radial gauge
// - <LeaderLine>: Native rotated 2D callout leader line + anchor dot (for ENT 3D tags)

import { Show, createMemo, createSignal } from "solid-js";
import { abgr, type PocketNode } from "../pocket_solid";

// ---------------------------------------------------------------------------
// 1. Native Touch ScrollView
// ---------------------------------------------------------------------------
export function ScrollView(props: {
  class?: string;
  height: number;
  children?: any;
}) {
  const [scrollY, setScrollY] = createSignal(0);
  const [maxScroll, setMaxScroll] = createSignal(0);
  let outerRef: PocketNode | undefined;
  let innerRef: PocketNode | undefined;

  function clampScroll(nextY: number) {
    let ms = maxScroll();
    if (outerRef && innerRef) {
      const [, , , vh] = __pocket.layoutOf(outerRef.id);
      const [, , , ch] = __pocket.layoutOf(innerRef.id);
      ms = Math.max(0, ch - (vh > 1 ? vh : props.height));
      setMaxScroll(ms);
    }
    setScrollY(Math.max(0, Math.min(ms, nextY)));
  }

  const thumbTop = createMemo(() => {
    const ms = maxScroll();
    if (ms <= 1) return 0;
    const trackH = Math.max(24, props.height - 8);
    const thumbH = Math.max(24, Math.min(trackH - 8, (props.height / (props.height + ms)) * trackH));
    return 4 + (scrollY() / ms) * (trackH - thumbH);
  });

  const thumbHeight = createMemo(() => {
    const ms = maxScroll();
    if (ms <= 1) return 0;
    const trackH = Math.max(24, props.height - 8);
    return Math.max(24, Math.min(trackH - 8, (props.height / (props.height + ms)) * trackH));
  });

  return (
    <view
      ref={(n) => { outerRef = n; }}
      class="w-full overflow-hidden relative"
      style={{ height: props.height }}
      hitPass={false}
      onScrollDelta={(dy) => clampScroll(scrollY() - dy)}
    >
      <view
        ref={(n) => { innerRef = n; }}
        class="w-full flex flex-col"
        style={{ translateY: -scrollY() }}
      >
        {props.children}
      </view>

      {/* Subtle Scrollbar Thumb (only visible when content overflows) */}
      <Show when={maxScroll() > 2}>
        <view
          class="absolute right-[2px] w-[3px] rounded-[2px] bg-[#94a3b899]"
          style={{ top: thumbTop(), height: thumbHeight() }}
        />
      </Show>
    </view>
  );
}

// ---------------------------------------------------------------------------
// 2. Cached Vector SVG / Canvas2D Icon Renderer (0ms/frame once cached!)
// ---------------------------------------------------------------------------
const iconTexCache = new Map<string, number>();

export function clearIconTexCache() {
  for (const h of iconTexCache.values()) {
    if (h >= 0) __pocket.freeTexture(h);
  }
  iconTexCache.clear();
}

// Pure M/L/H/V/Q/C/Z + Canvas2D geometric icons (zero unsupported SVG arc commands, crisp 64x64 POT!)
export const ICON_OPS: Record<string, (color: string, filled: boolean) => any[]> = {
  sound: (c) => [
    ["fillStyle", c], ["fillPath", "M11 5L6 9H2v6h4l5 4V5Z"],
    ["strokeStyle", c], ["lineWidth", 2.2], ["lineCap", "round"],
    ["beginPath"], ["arc", 12, 12, 5, -0.75, 0.75, false], ["stroke"],
    ["beginPath"], ["arc", 12, 12, 8.5, -0.8, 0.8, false], ["stroke"],
  ],
  muted: (c) => [
    ["fillStyle", c], ["fillPath", "M11 5L6 9H2v6h4l5 4V5Z"],
    ["strokeStyle", c], ["lineWidth", 2.2], ["lineCap", "round"],
    ["strokePath", "M15 9L21 15 M21 9L15 15"],
  ],
  undo: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.2], ["lineCap", "round"], ["lineJoin", "round"],
    ["strokePath", "M9 13L4 8L9 3 M4 8H14C17.5 8 20 10.5 20 14C20 17.5 17.5 20 14 20H10"],
  ],
  lock: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.2], ["lineCap", "round"],
    ["beginPath"], ["arc", 12, 9, 4, Math.PI, Math.PI * 2, false], ["stroke"],
    ["fillStyle", c], ["beginPath"], ["roundRect", 5, 10, 14, 10, 2.5], ["fill"],
  ],
  trophy: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.1], ["lineCap", "round"], ["lineJoin", "round"],
    ["strokePath", "M6 4H18V10C18 13.5 15.3 16 12 16C8.7 16 6 13.5 6 10V4Z M6 6H3V9C3 10.8 4.2 12 6 12 M18 6H21V9C21 10.8 19.8 12 18 12 M12 16V20 M8 20H16"],
  ],
  star: (c, filled) => [
    [filled ? "fillStyle" : "strokeStyle", c],
    ["lineWidth", 2.0],
    [filled ? "fillPath" : "strokePath", "M12 2L15.1 8.3L22 9.3L17 14.2L18.2 21L12 17.8L5.8 21L7 14.2L2 9.3L8.9 8.3Z"],
  ],
  snowflake: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.0], ["lineCap", "round"],
    ["strokePath", "M12 2V22 M2 12H22 M5 5L19 19 M19 5L5 19 M9.5 4.5L12 7L14.5 4.5 M9.5 19.5L12 17L14.5 19.5"],
  ],
  layers: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.0], ["lineCap", "round"], ["lineJoin", "round"],
    ["strokePath", "M12 3L2 8L12 13L22 8L12 3Z M2 13L12 18L22 13 M2 18L12 22L22 18"],
  ],
  tree: (c) => [
    ["fillStyle", c],
    ["fillPath", "M12 2L18 9H15L19 15H15.5L19.5 20H4.5L8.5 15H5L9 9H6L12 2Z"],
    ["fillRect", 10.5, 20, 3, 2.5],
  ],
  ginger: (c) => [
    ["fillStyle", c],
    ["circle", 12, 6, 3.2],
    ["fillPath", "M5 10.5H19V13.5H15.5V21H13V16.5H11V21H8.5V13.5H5V10.5Z"],
  ],
  stocking: (c) => [
    ["fillStyle", c],
    ["fillPath", "M9 3H16V13C16 16.5 13.5 19.5 9.5 20.5C6.5 21.2 4.5 19.2 5 16.8C5.4 14.8 7.2 13.8 9 13.2V3Z"],
  ],
  snowman: (c) => [
    ["fillStyle", c],
    ["circle", 12, 6.5, 3.2],
    ["circle", 12, 15.5, 5.2],
  ],
  brush: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.2], ["lineCap", "round"], ["lineJoin", "round"],
    ["strokePath", "M18.5 3.5L20.5 5.5L11 15L8 16L9 13L18.5 3.5Z M5 17C3.5 18 3 19.8 3 21C5 21 7 20.4 8 19"],
  ],
  eye: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.1], ["lineCap", "round"],
    ["strokePath", "M2 12Q12 4 22 12Q12 20 2 12Z"],
    ["fillStyle", c], ["circle", 12, 12, 3.0],
  ],
  pause: (c) => [
    ["fillStyle", c],
    ["beginPath"], ["roundRect", 6, 5, 4.2, 14, 1.2], ["fill"],
    ["beginPath"], ["roundRect", 13.8, 5, 4.2, 14, 1.2], ["fill"],
  ],
  camera: (c) => [
    ["strokeStyle", c], ["lineWidth", 2.0], ["lineJoin", "round"],
    ["strokePath", "M4 7H7.5L9.5 5H14.5L16.5 7H20V19H4V7Z"],
    ["beginPath"], ["arc", 12, 13, 3.5, 0, Math.PI * 2, false], ["stroke"],
  ],
};

export function getVectorIconHandle(
  name: string,
  size: number,
  color: string,
  filled = false,
): number {
  const key = `ico:${name}:${size}:${color}:${filled ? 1 : 0}`;
  const cached = iconTexCache.get(key);
  if (cached !== undefined) return cached;

  const builder = ICON_OPS[name];
  if (!builder) return -1;
  const px = 64; // Crisp 64x64 power-of-two retina texture for all vector icons!
  const sc = px / 24;
  const ops: any[] = [["scale", sc, sc], ...builder(color, filled)];
  const rgba = __native.renderCanvas2d(px, px, JSON.stringify(ops));
  if (!rgba || rgba.byteLength < px * px * 4) return -1;
  const handle = __pocket.uploadRgba(px, px, rgba, true);
  if (handle >= 0) iconTexCache.set(key, handle);
  return handle;
}

export function getCustomCanvasHandle(key: string, w: number, h: number, ops: any[]): number {
  const cached = iconTexCache.get(key);
  if (cached !== undefined) return cached;
  const rgba = __native.renderCanvas2d(w, h, JSON.stringify(ops));
  if (!rgba || rgba.byteLength < w * h * 4) return -1;
  const handle = __pocket.uploadRgba(w, h, rgba, true);
  if (handle >= 0) iconTexCache.set(key, handle);
  return handle;
}

export function SvgIcon(props: {
  name: string;
  size?: number;
  color?: string;
  filled?: boolean;
}) {
  const sz = () => props.size ?? 18;
  const handle = createMemo(() => getVectorIconHandle(props.name, sz(), props.color ?? "#f8fafc", !!props.filled));
  return <image style={{ width: sz(), height: sz() }} src={handle()} />;
}

// ---------------------------------------------------------------------------
// 3. Native PocketJS Radial Arc Gauge
// ---------------------------------------------------------------------------
export function ArcRing(props: {
  size: number;
  thickness?: number;
  pct: number; // 0..100
  color: number; // ABGR u32
  trackColor?: number;
}) {
  const thick = () => props.thickness ?? 4;
  const sweep = () => Math.max(0, Math.min(360, (props.pct / 100) * 360));
  return (
    <view class="relative" style={{ width: props.size, height: props.size }}>
      <view
        class="absolute inset-0"
        style={{
          width: props.size,
          height: props.size,
          bg: props.trackColor ?? abgr(0x1e3a5f, 0xcc),
          arcStart: 0,
          arcSweep: 360,
          arcWidth: thick(),
        }}
      />
      <Show when={sweep() > 1}>
        <view
          class="absolute inset-0"
          style={{
            width: props.size,
            height: props.size,
            bg: props.color,
            arcStart: 0,
            arcSweep: sweep(),
            arcWidth: thick(),
          }}
        />
      </Show>
    </view>
  );
}

// ---------------------------------------------------------------------------
// 4. Native 2D Leader Line + Dot (for ENT 3D anatomical structure callouts)
// ---------------------------------------------------------------------------
export function LeaderLine(props: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color?: number;
}) {
  const dx = () => props.x2 - props.x1;
  const dy = () => props.y2 - props.y1;
  const len = () => Math.hypot(dx(), dy());
  const deg = () => (Math.atan2(dy(), dx()) * 180) / Math.PI;
  const col = () => props.color ?? abgr(0xffffff, 0xd8);
  return (
    <Show when={len() > 2}>
      <view class="absolute inset-0">
        <view
          class="absolute"
          style={{
            left: props.x1,
            top: props.y1,
            width: len(),
            height: 1.5,
            bg: col(),
            originX: -0.5,
            originY: 0,
            rotate: deg(),
          }}
        />
        <view
          class="absolute"
          style={{
            left: props.x1 - 3,
            top: props.y1 - 3,
            width: 6,
            height: 6,
            radius: 3,
            bg: col(),
          }}
        />
      </view>
    </Show>
  );
}
