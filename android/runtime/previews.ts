// A large 2D result card is often drawn once, converted to a Blob and
// attached to the HUD. Mirror the visible canvas locally, independently
// of the Blob callback. Never poll or read the window's GPU surface.
type Canvas = HTMLCanvasElement & { _kind?: string; __trtKey?: number };

export const widgetPixels = 256 * 256;
const eligible = (c: Canvas) => c._kind === "2d" && c.width * c.height > widgetPixels;

export class CanvasPreviews {
  private cards = new WeakMap<Canvas, [number, number]>();
  private sent = new WeakSet<Canvas>();
  private queue = new Set<Canvas>();

  get pending() { return this.queue.size !== 0; }

  mark(c: Canvas) {
    if (!eligible(c)) return;
    this.cards.set(c, [c.width, c.height]);
    this.sent.delete(c);
    this.attach(c);
  }

  attach(c: Canvas) {
    if (c.isConnected && c.__trtKey && this.cards.has(c) && !this.sent.has(c)) this.queue.add(c);
  }

  // A newly created HUD needs the still-visible result again.
  reset() { this.sent = new WeakSet(); }

  take(images: Array<[number, string]>) {
    for (const c of this.queue) {
      this.queue.delete(c);
      if (!c.isConnected || !c.__trtKey || !eligible(c)) continue;
      const size = this.cards.get(c);
      if (!size || size[0] !== c.width || size[1] !== c.height) continue;
      this.sent.add(c);
      // One image per HUD tick. Limit pixels and the encoded bridge payload.
      const scale = Math.min(1, 448 / Math.max(c.width, c.height),
        Math.sqrt((336 * 448) / (c.width * c.height)));
      try {
        const out = c.ownerDocument.createElement("canvas");
        out.width = Math.max(1, Math.round(c.width * scale));
        out.height = Math.max(1, Math.round(c.height * scale));
        const ctx = out.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(c, 0, 0, out.width, out.height);
        const data = out.toDataURL("image/png");
        if (data.length < 840_000 && data.startsWith("data:image/png;base64,")) images.push([c.__trtKey, data]);
      } catch {
        // Failure to preview a canvas must not block the rest of the HUD.
      }
      return;
    }
  }
}
