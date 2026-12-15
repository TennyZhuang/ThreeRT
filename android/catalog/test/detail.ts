// Same-pose A/A/B comparisons in a single animation callback. LOD compares
// full-detail against the preset at 4x downsampling. Batching compares the
// same LOD streams with and without merging at native resolution. Only summary
// data leaves the page. These extra renders are unsuitable for timing.
type Diff = { mean: number; changedPercent: number };
type Counts = { draws:number; original:number; submitted:number };
export type Comparison = { source: string; repeat: Diff; detail: Diff; before:Counts; after:Counts };

function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): Diff {
  let error = 0, changed = 0;
  const pixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2])) / 3;
    error += d;
    if (d > 12) changed++;
  }
  return { mean: +(error / pixels).toFixed(5), changedPercent: +(100 * changed / pixels).toFixed(4) };
}

async function sample(r: any, target: any, ctx: CanvasRenderingContext2D) {
  if (!target) {
    const {width,height} = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(r.domElement, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  }
  // Some games render the world into a linear texture before their final
  // compositor. Compare that same target, with an approximate display gamma.
  const values = await r.readRenderTargetPixelsAsync(target, 0, 0, 1280, 720);
  const half = (globalThis as any).THREE.DataUtils.fromHalfFloat;
  const channel = (x: number) => {
    if (values instanceof Uint8Array) return x;
    const v = values instanceof Uint16Array ? half(x) : x;
    return 255 * Math.sqrt(Math.min(1, Math.max(0, v)));
  };
  const pixels = new Uint8ClampedArray(320 * 180 * 4);
  const stride = values.length / 720;
  for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) {
      sum += channel(values[(4*y+j) * stride + (4*x+k) * 4 + c]);
    }
    pixels[(y*320+x)*4+c] = sum / 16;
  }
  return pixels;
}

export function checkDetail(renderer: any, report: Promise<Comparison>[], mode:"batch"|"lod") {
  const batching = mode === "batch";
  const poses = batching ? [5,35,75,130,180] : [8,42];
  const canvas = document.createElement("canvas");
  canvas.width = batching ? 1280 : 320;
  canvas.height = batching ? 720 : 180;
  const ctx = canvas.getContext("2d", {willReadFrequently:true})!;
  const render = renderer.render;
  let calls = 0;
  renderer.render = function(scene: any, camera: any) {
    if (this.__comparing || (globalThis as any).__trial?.phase !== "active" ||
        !scene?.isScene || scene.children.length < 2) return render.call(this, scene, camera);
    const target = this.getRenderTarget();
    if (target && (target.width !== 1280 || target.height !== 720)) return render.call(this, scene, camera);
    if (batching && (target || scene.children.length <= 10)) return render.call(this, scene, camera);
    if (!poses.includes(++calls)) return render.call(this, scene, camera);
    const manager = this._geometries;
    const prev = manager.getIndex;
    const renderObjects = this._renderObjects;
    // Readback can cross the rapid preset's sun-shadow refresh interval.
    // Prime it on the first render. r187 shares one shadow map per camera
    // throughout this animation callback, keeping both measured poses alike.
    if ((globalThis as any).__boot?.preset === "rapid") {
      scene.traverse((o:any) => {
        if (o.isSunLight && o.castShadow && o.shadow?.map && !o.shadow.autoUpdate) o.shadow.needsUpdate = true;
      });
    }
    const draw = () => {
      this.__comparing = {draws:0,original:0,submitted:0};
      return render.call(this, scene, camera);
    };
    try {
      // The batch indices were already reduced when they were packed.
      // Bypass the render-list hook for both unmerged reference renders.
      if ((globalThis as any).batchStats(this)?.groups) {
        this._renderObjects = Object.getPrototypeOf(this)._renderObjects;
      }
      let full = true;
      if (!batching) manager.getIndex = function(ro: any) {
        const idx = full && !ro.material.wireframe ? ro.geometry.index : prev.call(this, ro);
        if (idx) manager.updateAttribute(idx, 2);
        return idx;
      };
      draw();
      const a = sample(this, target, ctx);
      draw();
      const b = sample(this, target, ctx);
      const before = this.__comparing;
      full = false;
      this._renderObjects = renderObjects;
      const result = draw();
      const c = sample(this, target, ctx);
      const after = this.__comparing;
      report.push(Promise.all([a,b,c]).then(([a,b,c]) => ({
        source: target ? "world target" : "canvas", repeat: diff(a,b), detail: diff(b,c), before, after,
      })));
      return result;
    } finally {
      this.__comparing = null;
      this._renderObjects = renderObjects;
      manager.getIndex = prev;
    }
  };
}
