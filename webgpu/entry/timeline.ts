// Shared across main views. Keep a single record per distinct compatibility
// state, not a copy of the whole scene per frame. Enabled only by analysis.
import type { Coverage, HybridDraw, HybridReport } from "@threert/three/hybrid";

type Counts = Record<Coverage, number>;
type Snapshot = { frame: number; views: number; fallbacks: number; counts: Counts };
type Finding = {
  scene: string; camera: string; sceneId: number; cameraId: number;
  draw: HybridDraw; first: number; last: number; frames: number;
};
export interface Timeline {
  frames: Snapshot[];
  findings: Finding[];
}

export class CoverageTimeline {
  private frames: Snapshot[] = [];
  private states = new Map<string, Finding>();

  add(frame: number, sceneId: number, cameraId: number, report: HybridReport) {
    let snap = this.frames.at(-1);
    if (!snap || snap.frame !== frame) {
      snap = { frame, views: 0, fallbacks: 0, counts: { full: 0, partial: 0, raster: 0, risk: 0, overlay: 0 } };
      this.frames.push(snap);
    }
    snap.views++;
    if (report.rasterReason) snap.fallbacks++;
    for (const key of Object.keys(report.counts) as Coverage[]) snap.counts[key] += report.counts[key];
    for (const draw of report.draws) {
      if (draw.coverage === "full" && !draw.packedTextures.length) continue;
      // A growing drawRange or particle count is not a new failure.
      const key = JSON.stringify([sceneId, cameraId, draw.objectId, draw.group, draw.materialId,
        draw.coverage, draw.role, draw.hitModel, draw.compiled, draw.issues, draw.packedTextures]);
      const old = this.states.get(key);
      if (!old) this.states.set(key, { scene: report.scene, camera: report.camera, sceneId, cameraId,
        draw, first: frame, last: frame, frames: 1 });
      else if (old.last !== frame) {
        old.last = frame;
        old.frames++;
      }
    }
  }

  result(): Timeline { return { frames: this.frames, findings: [...this.states.values()] }; }
}
