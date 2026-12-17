import assert from "node:assert/strict";
import test from "node:test";
import { CanvasPreviews } from "../../../runtime/dom/previews.ts";

function fixture(id=42) {
  const draws: number[][] = [];
  const png = "data:image/png;base64,AAAA";
  const out = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (c: any, ...rect: number[]) => {
      assert.equal(c, canvas);
      draws.push(rect);
    }}),
    toDataURL: (format: string) => { assert.equal(format, "image/png"); return png; },
  };
  const canvas: any = {
    width: 1080, height: 1440, _kind: "2d", __trtKey: id, isConnected: true,
    ownerDocument: { createElement: () => out },
  };
  return { canvas, draws, png, out };
}

test("large attached result artwork is mirrored once at a bounded size with the original aspect", () => {
  const previews = new CanvasPreviews();
  const { canvas, draws, png } = fixture();
  const sent: Array<[number, string]> = [];
  previews.mark(canvas);
  previews.mark(canvas);
  assert.equal(previews.pending, true);
  previews.take(sent);
  previews.attach(canvas);
  previews.take(sent);
  assert.equal(previews.pending, false);
  assert.deepEqual(draws, [[0, 0, 336, 448]]);
  assert.deepEqual(sent, [[42, png]]);
  previews.reset();
  previews.attach(canvas);
  previews.take(sent);
  assert.equal(sent.length, 2);
  previews.mark(canvas);
  previews.take(sent);
  assert.equal(sent.length, 3);
  assert.deepEqual([canvas.width, canvas.height], [1080, 1440]);
});

test("a result may be encoded before attachment, but offscreen, GPU and tiny canvases stay private", () => {
  const previews = new CanvasPreviews();
  const { canvas, draws } = fixture();
  canvas.isConnected = false;
  previews.mark(canvas);
  previews.mark({ ...canvas, isConnected: true, _kind: "webgpu" });
  previews.mark({ ...canvas, isConnected: true, width: 256, height: 256 });
  assert.equal(previews.pending, false);
  canvas.isConnected = true;
  previews.attach(canvas);
  assert.equal(previews.pending, true);
  canvas.isConnected = false;
  previews.take([]);
  assert.equal(previews.pending, false);
  canvas.isConnected = true;
  previews.attach(canvas);
  canvas.width++;
  previews.take([]);
  assert.deepEqual(draws, []);
});

test("a failed, oversized or invalid encode cannot block other widgets or flood the bridge", () => {
  const previews = new CanvasPreviews();
  const sent: Array<[number, string]> = [];
  const a = fixture(), b = fixture(7), c = fixture(8), d = fixture(9);
  a.out.toDataURL = () => { throw Error("Out of memory"); };
  b.out.toDataURL = () => b.png + "x".repeat(840_000);
  c.out.toDataURL = () => "data:image/svg+xml,";
  for (const card of [a,b,c,d]) previews.mark(card.canvas);
  for (let i=0; i<3; i++) { previews.take(sent); assert.deepEqual(sent, []); }
  previews.take(sent);
  assert.deepEqual(sent, [[9, d.png]]);
  assert.equal(previews.pending, false);
});
