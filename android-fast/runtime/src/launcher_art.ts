// Procedural 512x256 RGBA cover artwork for the PocketJS handheld launcher.
// Rendered once per title via Android native Canvas2D (Path2D, gradients, transforms)
// and uploaded directly into PocketJS with IMG_FLAG_LINEAR for razor-sharp scaling.

import { MiniCanvasElement } from "./dom";

const TAU = Math.PI * 2;
const WHITE = "#fff9e9";

function wash(c: any, start: string, end: string, w = 512, h = 256) {
  const g = c.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, start);
  g.addColorStop(1, end);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
}

function disk(c: any, x: number, y: number, r: number, color: string) {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = color;
  c.fill();
}

function line(c: any, color: string, width: number, ...pts: number[]) {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.lineCap = "round";
  c.lineJoin = "round";
  c.lineWidth = width;
  c.strokeStyle = color;
  c.stroke();
}

function sparks(c: any, color: string) {
  for (const [x, y, r] of [[76, 80, 10], [128, 171, 6], [395, 55, 7], [446, 168, 13], [47, 208, 4], [358, 221, 6]]) {
    line(c, color, 3, x - r, y, x + r, y);
    line(c, color, 3, x, y - r, x, y + r);
  }
}

function drawCandy(c: any) {
  wash(c, "#8d1848", "#f75162");
  for (let x = -200; x < 540; x += 72) line(c, "#ffaab024", 30, x, 280, x + 196, -10);
  sparks(c, "#ffd593");
  c.translate(256, 123);
  c.rotate(-0.26);
  const P2D = (globalThis as any).Path2D;
  for (const sign of [-1, 1]) {
    c.save();
    c.scale(sign, 1);
    c.fillStyle = "#70eac8";
    c.fill(new P2D("M60 0 L142 -56 L138 -34 L160 -28 L150 0 L164 19 L137 30 L146 58 Z"));
    c.fillStyle = "#05877f";
    c.fill(new P2D("M60 0 L144 -14 L128 3 L145 21 Z"));
    c.restore();
  }
  disk(c, 0, 10, 97, "#8e143e");
  disk(c, 0, 0, 97, WHITE);
  for (let i = 0; i < 9; ++i) {
    c.rotate(TAU / 9);
    c.fillStyle = "#f22d52";
    c.fill(new P2D("M0 0 Q0 -64 65 -61 Q75 -50 82 -34 Q22 -51 0 0"));
  }
  line(c, "#ffffffc0", 7, -70, -22, -64, -36, -49, -55);
  disk(c, -33, -64, 4, WHITE);
}

function drawDerby(c: any) {
  wash(c, "#e94b13", "#ffbc31");
  for (let i = 0; i < 13; ++i) {
    const y = i * 22;
    line(c, i % 2 ? "#791f1e73" : "#fff0ba78", i % 2 ? 13 : 6, -15, y, 170 + (i % 5) * 35, y - 60);
  }
  c.save();
  c.translate(425, -4);
  c.transform(1, 0.2, -0.42, 1, 0, 0);
  for (let y = -2; y < 9; ++y) {
    for (let x = 0; x < 3; ++x) {
      c.fillStyle = (x + y) & 1 ? "#ffe6af" : "#262133";
      c.fillRect(x * 35, y * 35, 35.5, 35.5);
    }
  }
  c.restore();
  c.translate(252, 127);
  c.transform(0.91, -0.22, 0, 1, 0, 0);
  disk(c, -12, 7, 106, "#333348");
  disk(c, 5, 0, 106, "#181723");
  for (let i = 0; i < 24; ++i) {
    c.rotate(TAU / 24);
    line(c, "#494253", 5, -7, -97, 3, -87);
  }
  disk(c, 0, 0, 73, "#fff0ca");
  disk(c, 0, 0, 65, "#805344");
  disk(c, 0, 0, 56, "#282333");
  for (let i = 0; i < 5; ++i) {
    c.rotate(TAU / 5);
    line(c, "#ffb34b", 18, 0, 0, -10, -53);
    line(c, "#ffecd1", 6, 2, -22, -5, -53);
  }
  disk(c, 0, 0, 20, "#ff7333");
  disk(c, 0, 0, 11, "#272337");
}

function drawSnow(c: any) {
  wash(c, "#154789", "#14b7d8");
  for (let k = 0; k < 2; ++k) {
    c.fillStyle = k ? "#7bfff958" : "#b4fff931";
    c.beginPath();
    c.moveTo(0, 256);
    for (let i = 0; i <= 11; ++i) c.lineTo(i * 55 - 8, (i + k) % 2 ? 194 : 60 + ((i * 29) % 83));
    c.lineTo(512, 256);
    c.closePath();
    c.fill();
  }
  for (let i = 1; i < 58; ++i) disk(c, (i * 149) % 509, ((i * 991) % 383) * 0.65, (i % 4) + 1, "#dcfaffb3");
  c.translate(256, 130);
  c.rotate(0.2);
  for (let i = 0; i < 6; ++i) {
    c.rotate(TAU / 6);
    line(c, "#1461a4", 19, 0, 0, 0, -93);
    line(c, "#e4feff", 13, 0, -3, 0, -99);
    line(c, "#e4feff", 11, -28, -82, 0, -58, 28, -82);
    line(c, "#b8f4ff", 10, -18, -49, 0, -35, 18, -49);
    disk(c, 0, -103, 9, WHITE);
  }
  disk(c, 0, 0, 22, WHITE);
  disk(c, 0, 0, 12, "#68d9ee");
}

function drawAnatomy(c: any) {
  wash(c, "#054456", "#009f8c");
  for (let i = 0; i < 17; ++i) line(c, "#a8f7ed24", 1, i * 32, 0, i * 32, 256);
  for (let i = 0; i < 9; ++i) line(c, "#a8f7ed24", 1, 0, i * 32, 512, i * 32);
  const curve = (x: number) => 63 * Math.cos((x * Math.PI) / 150);
  c.translate(256, 128);
  c.rotate(-0.37);
  for (let i = -18; i <= 18; ++i) {
    const x = i * 15;
    line(c, "#7befe2", 5, x, -curve(x), x, curve(x));
  }
  for (let i = -2; i <= 2; ++i) {
    for (const sign of [-1, 1]) {
      const color = sign === 1 ? "#ff8877" : "#e5fff8";
      const pts: number[] = [];
      for (let x = 150 * i - 75; x <= 150 * i + 75; x += 4) pts.push(x, sign * curve(x));
      line(c, "#073e51", 21, ...pts);
      line(c, color, 13, ...pts);
    }
  }
}

function drawBull(c: any) {
  wash(c, "#591b14", "#d96b27");
  // Arena dusk sun & dust glow
  disk(c, 256, 168, 120, "#ffbe5533");
  disk(c, 256, 168, 78, "#ffd47948");
  // Rodeo arena fence lines
  for (let y = 178; y <= 238; y += 20) line(c, "#2d110e88", 5, 0, y, 512, y);
  for (let x = 32; x < 512; x += 64) line(c, "#2d110e99", 7, x, 168, x, 256);
  // Iconic bull head & sweeping horns
  const P2D = (globalThis as any).Path2D;
  c.save();
  c.translate(256, 124);
  // Sweeping horns
  c.fillStyle = "#fff1d0";
  c.fill(new P2D("M-34 -18 Q-110 -24 -132 -88 Q-102 -54 -36 -46 Z"));
  c.fill(new P2D("M34 -18 Q110 -24 132 -88 Q102 -54 36 -46 Z"));
  // Bull silhouette
  c.fillStyle = "#261110";
  c.fill(new P2D("M-52 -42 L52 -42 L68 -4 L44 58 L18 76 L-18 76 L-44 58 L-68 -4 Z"));
  // Ears
  c.fill(new P2D("M-50 -24 L-88 -12 L-56 6 Z"));
  c.fill(new P2D("M50 -24 L88 -12 L56 6 Z"));
  // Glowing eyes & nose ring
  disk(c, -22, -4, 7, "#ff9145");
  disk(c, 22, -4, 7, "#ff9145");
  line(c, "#ffd27d", 7, -14, 58, -18, 74, 0, 84, 18, 74, 14, 58);
  // Bold "8s" rodeo timer badge
  c.fillStyle = "#fff9e9";
  c.font = "bold 28px sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText("8s", 0, -22);
  c.restore();
}

function drawMark(c: any) {
  wash(c, "#1a1e28", "#262b38", 128, 128);
  const P2D = (globalThis as any).Path2D;
  c.save();
  c.translate(64, 64);
  // Vibrant ThreeRT geometric cube mark
  c.fillStyle = "#ff9145";
  c.fill(new P2D("M0 -44 L40 -22 L0 0 L-40 -22 Z"));
  c.fillStyle = "#e06424";
  c.fill(new P2D("M-40 -22 L0 0 L0 44 L-40 22 Z"));
  c.fillStyle = "#ffb870";
  c.fill(new P2D("M40 -22 L0 0 L0 44 L40 22 Z"));
  c.restore();
}

const artCache = new Map<string, { w: number; h: number; pixels: Uint8Array }>();

export function buildLauncherArt(slug: string): { w: number; h: number; pixels: Uint8Array } {
  const cached = artCache.get(slug);
  if (cached) return cached;
  const isMark = slug === "mark";
  const w = isMark ? 128 : 512;
  const h = isMark ? 128 : 256;
  const cv = new MiniCanvasElement();
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d")!;
  if (slug === "candy") drawCandy(ctx);
  else if (slug === "derby") drawDerby(ctx);
  else if (slug === "snowball") drawSnow(ctx);
  else if (slug === "ent") drawAnatomy(ctx);
  else if (slug === "bull") drawBull(ctx);
  else drawMark(ctx);

  const r = ctx._rasterize();
  const out = r ? { w: r.w, h: r.h, pixels: r.rgba } : { w: 1, h: 1, pixels: new Uint8Array([34, 37, 44, 255]) };
  artCache.set(slug, out);
  return out;
}

export function uploadPocketArt(slug: string): number {
  const art = buildLauncherArt(slug);
  const entry = new Uint8Array(8 + art.pixels.byteLength);
  const dv = new DataView(entry.buffer);
  dv.setUint16(0, art.w, true);
  dv.setUint16(2, art.h, true);
  entry[4] = 3; // PSM_8888
  entry[5] = 2; // IMG_FLAG_LINEAR
  entry.set(art.pixels, 8);
  return __pocket.uploadImgEntry(entry);
}
