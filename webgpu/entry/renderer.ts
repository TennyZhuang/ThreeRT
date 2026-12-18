// Build-time replacement for the named WebGPURenderer export in an --entry
// bundle. The normal Three.js build, the app's files and the renderer
// prototype are untouched. Only presentation sources and explicit opt-ins enter the RT pass.
import { WebGPURenderer as Base, QuadMesh, Scene, type Camera, type Object3D } from "three/webgpu";
import { type HybridCompileOptions, type HybridStats, compileHybridView, createHybridPass, MaterialWarmup, HybridViews, renderRasterView, retainShadowSources } from "@threert/three/hybrid";
import { lightingOptions, prewarm } from "./lighting.ts";
import { bindWindow, unbindWindow, sys } from "./platform.ts";
import { CoverageTimeline } from "./timeline.ts";
export * from "three/webgpu";

let timeline: CoverageTimeline | undefined;

export class WebGPURenderer extends Base {
  private readonly views = new HybridViews();
  private pass?: ReturnType<typeof createHybridPass>;
  private quality?: number;
  private shadowLimit = 0;
  private raySampling?: string;
  private reflectionMode?: string;
  private readonly warmup = prewarm ? new MaterialWarmup() : undefined;
  private drawing = false;
  private released = false;
  private readonly releaseSources = retainShadowSources(this);
  private skipped = false;
  private analyzing: "off" | "report" | "coverage" = "off";
  private reasons = new Set<string | null>();

  constructor(parameters: ConstructorParameters<typeof Base>[0] = {}) {
    if (parameters.forceWebGL) throw new Error("The native entry requires WebGPURenderer with WebGPU");
    super({ ...parameters, canvas: bindWindow(parameters.canvas) });
    sys.profileRenderer?.(this);
  }

  /** Live counters for the most recent hybrid view. Observing them never creates a pass. */
  get hybridStats(): Readonly<HybridStats> | undefined {
    return this.pass?.stats;
  }

  /** Query after init, before opting lights into hardware shadows. Preparing
   * the pass is intentional here. A raster mode or unsupported GPU gets zero. */
  getHybridShadowLimit() {
    if (!this.initialized || this.released || sys.mode === "raster" || sys.mode === "maps") return 0;
    const pass = this.drawing ? this.pass : this.ensurePass();
    return pass?.available ? this.shadowLimit : 0;
  }

  /** Notify the desktop entry of an application-defined cut before rendering. */
  resetHybridHistory() {
    this.pass?.resetHistory();
  }

  private changed() {
    return this.quality !== sys.balanced || this.raySampling !== sys.raySampling || this.reflectionMode !== sys.reflectionMode;
  }

  private ensurePass() {
    const changed = this.changed();
    if (!this.pass || changed) {
      this.pass?.dispose();
      this.quality = sys.balanced;
      this.raySampling = sys.raySampling;
      this.reflectionMode = sys.reflectionMode;
      const options = lightingOptions();
      this.shadowLimit = options.shadows ? options.maxShadowLights ?? 3 : 0;
      this.pass = createHybridPass(this, { ...options, backgroundCompile: !!sys.backgroundCompile });
      this.analyzing = "off";
    }
    return this.pass;
  }

  override compileAsync(scene: Object3D, camera: Camera, ...options: HybridCompileOptions) {
    const args: Parameters<Base["compileAsync"]> = [scene,camera,...options];
    return compileHybridView(this,args,()=>super.compileAsync(...args),()=>{
      if (this.drawing || this.released || sys.mode === "raster" || sys.mode === "maps") return;
      // A running game may compile a partial scene before the loader adds
      // the last materials. Finish Three's compile, then use the actual view
      // for the optional RT work. Explicit prewarming still waits for both.
      if (sys.backgroundCompile && !prewarm && this.getAnimationLoop() && this.pass?.stats.rasterReason !== "pipeline-error") return;
      return this.ensurePass();
    });
  }

  override render(scene: Object3D, camera: Camera) {
    if (this.drawing || !this.initialized) return super.render(scene,camera);
    if (scene instanceof QuadMesh) {
      this.views.present(this, scene, () => super.render(scene, camera));
      if (sys.analyze && sys.frameIndex === sys.frames - 1 && this.views.viewFailure) {
        console.warn("ThreeRT", this.views.viewFailure);
      }
      return;
    }
    if (!(scene instanceof Scene)) return super.render(scene,camera);
    return this.views.draw(this, scene, camera, main => this.drawScene(scene,camera,!main));
  }

  private drawScene(scene: Scene, camera: Camera, auxiliary: boolean) {
    if (auxiliary && !this.warmup) return super.render(scene,camera);
    this.drawing = true;
    const maps = this.shadowMap.enabled;
    try {
      const { mode } = sys;
      if (auxiliary) {
        renderRasterView(this, () => super.render(scene,camera),this.warmup,scene,camera);
      } else if (mode === "raster" || mode === "maps") {
        // The game keeps moving with tracing disabled. The old guides and
        // the reconstruction provider no longer describe the previous frame.
        this.skipped = true;
        if (mode === "maps") this.shadowMap.enabled = true;
        renderRasterView(this, () => super.render(scene, camera),this.warmup,scene,camera,true);
      } else {
        const analyze = !!sys.analyze && (sys.frameIndex ?? 0) === sys.frames - 1;
        const changed = this.changed();
        const pass = this.ensurePass();
        if (this.skipped) pass.resetHistory();
        const watch = !!sys.analyze && !!sys.analyzeAll;
        const diagnostic = analyze ? "coverage" : watch ? "report" : "off";
        if (this.analyzing !== diagnostic) {
          pass.setDiagnostics(diagnostic);
          this.analyzing = diagnostic;
        }
        pass.render(scene, camera);
        if (watch && pass.diagnostics) {
          timeline ??= new CoverageTimeline();
          timeline.add((sys.frameIndex ?? 0)+1, scene.id, camera.id, pass.diagnostics);
          if (analyze) console.log("threeRT-timeline", JSON.stringify(timeline.result()));
        }
        if (analyze) console.log("threeRT-coverage", JSON.stringify(pass.diagnostics));
        if (this.skipped || changed || sys.frameIndex === sys.frames - 1 || !this.reasons.has(pass.stats.rasterReason)) {
          this.reasons.add(pass.stats.rasterReason);
          console.log("entry", JSON.stringify(pass.stats));
        }
        this.skipped = false;
      }
    } finally {
      this.shadowMap.enabled = maps;
      this.drawing = false;
    }
  }

  override dispose() {
    this.released = true;
    this.releaseSources();
    this.pass?.dispose();
    this.pass = undefined;
    unbindWindow(this.domElement);
    return super.dispose();
  }
}
