/// <reference types="@webgpu/types" />
// Owns the resources and execution order of one hybrid view. Both explicit
// compilation and a draw use the same scene selection and shader variants.
import * as THREE from "three/webgpu";
import {
  attributeBuffer,
  type NativeBackend,
  type RayScene,
  flow,
  type Context,
  type Shadow,
  type Builder,
} from "./three-compat.ts";
import {
  Fn,
  clearcoat,
  clearcoatNormalView,
  clearcoatRoughness,
  context,
  ivec2,
  normalView,
  output,
  positionViewDirection,
  roughness,
  screenCoordinate,
  specularColorBlended,
  textureLoad,
  int,
  vec3,
  vec4,
} from "three/tsl";
import { visibilityWGSL, reflectionNormalBinding, extraShadowCapacity, extraShadowStride } from "./hybrid-visibility.ts";
import { traceLayout } from "./hybrid-trace-layout.ts";
import { Reconstruction } from "./hybrid-reconstruction.ts";
import { VisibilityPipelines } from "./hybrid-pipelines.ts";
import { TemporalFilter, motionBinding } from "./hybrid-temporal.ts";
import { EmissionHistory, writeEnvironmentTint } from "./hybrid-light-history.ts";
import { ParticlePass } from "./hybrid-particles.ts";
import { RayEffects } from "./hybrid-effects.ts";
import { DeformationPass } from "./hybrid-deform.ts";
import { mediaFloats } from "./hybrid-media.ts";
import { MaterialWarmup } from "./hybrid-warmup.ts";
import type { Surface } from "./hybrid-sections.ts";
import type { HybridInspector } from "./hybrid-diagnostics.ts";
import { mutePrepassCallbacks, NormalMaterials, normalTarget, normalMRT } from "./hybrid-prepass.ts";
import { ReflectionPass } from "./hybrid-reflections.ts";
import { counterBinding, RayProbe } from "./hybrid-counters.ts";
import { checkRaySampling, type RaySampling } from "./hybrid-sampling.ts";
import type { DirectLight as Light } from "./hybrid-lights.ts";
import { BounceMaterials } from "./hybrid-bounce.ts";
import { clamp, emptyStats, type RasterReason, type HybridOptions, type HybridStats } from "./hybrid-options.ts";
import { SceneDraws, type Preview } from "./hybrid-gather.ts";

export type Draw = NonNullable<ReturnType<THREE.WebGPURenderer["getRenderObjectFunction"]>>;

export class VisibilityPass {
  private readonly diffuseBounces?: number;
  private gbuffer = normalTarget();
  private origins = false;
  private vertexMotion = false;
  private reflectionNormals = false;
  private readonly normals = new NormalMaterials();
  private readonly deformations: DeformationPass;
  private readonly effects = new RayEffects();
  private readonly particles: ParticlePass;
  private readonly outputs = [new THREE.StorageTexture()];
  // Float offsets of the aligned vec4s in hybrid-visibility.ts::Params.
  // The optional projection is last, leaving media offsets identical for
  // all variants and the ordinary visibility upload the same size.
  private readonly projectedParams = new Float32Array(152 + mediaFloats + 16 + extraShadowCapacity * extraShadowStride);
  private readonly params = this.projectedParams.subarray(0, 152 + mediaFloats);
  private readonly withProjection = this.projectedParams.subarray(0, this.params.length + 16);
  private shadowLayers = 3;
  private readonly sampling: Float32Array;
  private readonly settings: Float32Array;
  private readonly bounceSamples: Float32Array;
  private readonly secondaryDistance?: number;
  readonly reflections?: ReflectionPass;
  readonly probe?: RayProbe;
  private readonly raySampling: RaySampling;
  private readonly size = new THREE.Vector2();
  private readonly viewport = new THREE.Vector4();
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  readonly warmup?: MaterialWarmup;
  private readonly backgroundCompile: boolean;
  private readonly splitVisibility?: boolean;
  private readonly draws: SceneDraws;
  private readonly lights: Light[] = [];
  private readonly pipelines: VisibilityPipelines;
  private resolve?: GPUComputePipeline;
  private readonly denoise: boolean;
  private readonly half: boolean;
  private readonly temporal?: TemporalFilter;
  private readonly filter: "off" | "spatial" | "temporal";
  private readonly reconstruction?: Reconstruction;
  private readonly outputTextures: GPUTexture[] = [];
  private readonly bounce?: BounceMaterials;
  private readonly hits: BounceMaterials;
  private readonly uniform: GPUBuffer;
  private readonly renderer: THREE.WebGPURenderer;
  private readonly backend: NativeBackend;
  private readonly device: GPUDevice;
  private readonly rays: RayScene;
  inspector?: HybridInspector;
  private readonly shadows: boolean;
  private group?: GPUBindGroup;
  private filterGroup?: GPUBindGroup;
  private joint = false;
  private readonly raw: GPUTexture[] = [];
  // RGB visibility for thin colored sheets and additional direct lights.
  private readonly chroma = new THREE.StorageArrayTexture(1, 1, 3);
  private chromaRaw?: GPUTexture;
  private colored = false;
  private sceneVersion = -1;
  private textureVersion = -1;
  private lighting?: Context;
  private dataContext?: Context;
  private dataSource?: Context;
  private dataVersion = -1;
  private previousContext?: Context;
  private lightKey = "";

  constructor(
    renderer: THREE.WebGPURenderer,
    options: HybridOptions,
    backend: NativeBackend,
    device: GPUDevice,
    rays: RayScene,
    inspector?: HybridInspector
  ) {
    this.inspector = inspector;
    this.warmup = options.prewarm ? new MaterialWarmup() : undefined;
    this.backgroundCompile = !!options.backgroundCompile;
    this.splitVisibility = options.splitVisibility;
    this.renderer = renderer;
    this.device = device;
    this.rays = rays;
    this.particles = new ParticlePass(renderer, device, a => attributeBuffer(renderer, a, 3));
    this.deformations = new DeformationPass(
      device,
      renderer,
      a => attributeBuffer(renderer, a, 3),
      t => backend.get(t).texture
    );
    rays.profileHybrid?.(this);
    this.backend = backend;
    this.shadows = options.shadows ?? true;
    const maxShadowLights = options.maxShadowLights ?? 3;
    if (!Number.isInteger(maxShadowLights) || maxShadowLights < 1 || maxShadowLights > 3 + extraShadowCapacity)
      throw new RangeError("maxShadowLights must be an integer from 1 to 11");
    this.half = options.rayScale === 0.5;
    this.raySampling = checkRaySampling(options.raySampling);
    const countRays = (options.reflectionSamples ?? 0) >= 1 && !!options.reflectionCounters;
    if (options.samplingCounters || countRays) this.probe = new RayProbe(device, !!options.samplingCounters, countRays);
    const mode = options.reflectionMode ?? "hardware";
    if ((options.reflectionSamples ?? 0) >= 1 && mode !== "hardware") {
      this.reflections = new ReflectionPass(device, mode);
    }
    const reuse = this.reflections?.reuse;
    this.sampling = this.params.subarray(32, 36);
    this.settings = this.params.subarray(36, 40);
    this.bounceSamples = this.params.subarray(68, 72);
    const denoiser =
      options.denoiser ??
      (options.denoise === false ? "off" : this.raySampling === "adaptive" ? "temporal" : "spatial");
    this.denoise = this.half || denoiser !== "off";
    const joint = denoiser === "dlss-rr" || denoiser === "metalfx-denoised";
    const upscale = options.upscaler ?? "off";
    if (reuse || upscale !== "off" || denoiser === "oidn" || joint) {
      this.reconstruction = new Reconstruction(renderer, rays, t => backend.get(t).texture, options);
    }
    const accumulate = denoiser === "temporal" || denoiser === "auto" || joint;
    this.filter = accumulate ? "temporal" : denoiser === "off" ? "off" : "spatial";
    if (reuse || accumulate || (upscale !== "off" && upscale !== "fsr")) {
      this.temporal = new TemporalFilter(
        Math.floor(clamp(options.historyLength ?? 12, 2, 32)),
        accumulate,
        reuse || this.raySampling === "adaptive"
      );
    }
    this.pipelines = new VisibilityPipelines(device, this.denoise, this.temporal);
    if ((options.diffuseSamples ?? 0) >= 1 || (options.reflectionSamples ?? 0) >= 1) {
      this.bounce = new BounceMaterials(
        renderer,
        device,
        t => backend.get(t).texture,
        this.reflections?.mode,
        countRays
      );
      this.bounceSamples[0] = Math.floor(clamp(options.diffuseSamples ?? 0, 0, 64));
      if (this.bounceSamples[0]) this.diffuseBounces = options.diffuseBounces;
      if (this.diffuseBounces && this.temporal) this.bounce.emissions = new EmissionHistory();
      this.bounceSamples[1] = Math.floor(clamp(options.reflectionSamples ?? 0, 0, 64));
      this.bounceSamples[2] = options.reflectionBounces ?? 1;
      // Unused w channels in the direction vectors. LightWriter only
      // writes xyz. These runtime limits never change a pipeline layout.
      this.params[87] = options.maxTransparentLayers ?? 4;
      this.params[91] = options.maxTransmissionCrossings ?? 4;
      this.outputs.push(new THREE.StorageTexture(), new THREE.StorageTexture());
      this.outputs[1].type = this.outputs[2].type = THREE.HalfFloatType;
    }
    this.hits =
      this.bounce ?? new BounceMaterials(renderer, device, t => backend.get(t).texture, "hardware", false, true);
    for (const texture of this.outputs) texture.generateMipmaps = false;
    this.chroma.generateMipmaps = false;
    if (options.lightRadius !== undefined) this.hits.lightWriter.defaultRadius = clamp(options.lightRadius, 0, 1000);
    if (this.temporal) this.temporal.lighting.writer = this.hits.lightWriter;
    this.sampling[1] = Math.floor(clamp(options.shadowSamples ?? 8, 1, 128));
    this.sampling[3] = clamp(options.aoRadius ?? 1, 0, 1e6);
    this.sampling[2] = this.sampling[3] ? Math.floor(clamp(options.aoSamples ?? 8, 0, 128)) : 0;
    this.settings[0] = clamp(options.normalBias ?? 0.002, 0, 1e3);
    this.settings[1] = clamp(options.aoStrength ?? 1, 0, 1);
    this.settings[2] = clamp(options.shadowDistance ?? 1000, 0.001, 1e8);
    const limit = options.secondaryDistance ?? options.shadowDistance;
    if (limit !== undefined) this.secondaryDistance = clamp(limit, 0.001, 1e8);
    this.draws = new SceneDraws({
      renderer,
      device,
      rays,
      deformations: this.deformations,
      motion: this.temporal?.motion,
      shadows: this.shadows,
      maxShadowLights: this.shadows ? maxShadowLights : 3,
      worldEffects: options.effects === "world",
      bounce: !!this.bounce,
      occlusion: this.sampling[2] > 0,
      reflections: this.reflections,
      mirrors: this.bounceSamples[1] > 0,
    });
    this.uniform = device.createBuffer({
      size: this.projectedParams.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  private prepare(stats: HybridStats) {
    const { device, hits: bounce } = this;
    const motion = this.temporal?.motion;
    if (motion) {
      const buffer = motion.rows.buffer;
      stats.motionUploadBytes = motion.rows.upload(device);
      if (buffer !== motion.rows.buffer) this.group = undefined;
      stats.movingInstances = motion.moving;
    }
    stats.denoiser = this.filter;
    const prev = bounce?.version;
    stats.normalUploadBytes = bounce?.upload(device) ?? 0;
    if (bounce) {
      stats.materialUploadBytes = bounce.uploadBytes;
      stats.cubeTextures = bounce.textures.cubes;
      stats.volumeTextures = bounce.textures.volumes;
      stats.sampledTextures = bounce.textures.count + stats.cubeTextures + stats.volumeTextures;
      stats.packedTextures = bounce.textures.packed;
      stats.textureCopies = bounce.textures.copies;
      stats.skippedTextures = bounce.textures.skipped;
      stats.fallbackMaterials = bounce.dropped;
      stats.partialMaterials = bounce.partial;
      stats.materialPrograms = bounce.functions.count;
      stats.programmedMaterials = bounce.programmed;
      stats.volumes = bounce.media.count;
      stats.skippedVolumes = bounce.media.skipped;
      if (prev !== bounce.version || this.textureVersion !== bounce.textures.version) {
        this.group = undefined;
        this.textureVersion = bounce.textures.version;
      }
    }
    const variant = this.variant(bounce, this.origins, stats);
    const { batch, source, switched } = this.pipelines.use(variant.key, variant.code);
    this.colored = stats.coloredShadows || stats.lights > 3;
    const layers = Math.max(3, stats.lights);
    if (this.shadowLayers !== layers) {
      this.shadowLayers = layers;
      this.chromaRaw?.destroy();
      this.chromaRaw = undefined;
      this.group = this.filterGroup = undefined;
    }
    stats.pipelineSource = source;
    stats.visibilityPasses = batch.indirectLight ? 2 : 1;
    if (switched) {
      this.group = this.filterGroup = undefined;
      this.resolve = batch.resolve;
      this.temporal?.usePipelines(batch.reproject!, batch.accumulate);
    }
    return batch;
  }

  private get traceGloss() {
    return !!this.diffuseBounces && !!this.bounceSamples[1];
  }

  private variant(
    bounce: BounceMaterials,
    origins: boolean,
    stats: HybridStats,
    vertexMotion = this.vertexMotion,
    reflectionNormals = this.reflectionNormals,
    groups?: boolean
  ) {
    const split = !!bounce.code && (this.splitVisibility ?? bounce.separateCoverage);
    const colored = (stats.coloredShadows = bounce.tintedShadows && stats.lights > 0);
    const sampling = (stats.raySampling =
      this.raySampling === "adaptive" && (!this.temporal?.accumulateLighting || this.temporal.joint)
        ? "sobol"
        : this.raySampling);
    const key =
      sampling +
      bounce.code +
      bounce.coverage +
      Number(bounce.tintedShadows) +
      Number(colored) +
      Number(origins) +
      Number(vertexMotion) +
      Number(reflectionNormals) +
      Number(this.traceGloss) +
      Number(stats.lights > 3) +
      Number(split);
    const code = () => {
      const options = {
        bounce: bounce.code,
        coverage: bounce.coverage,
        half: this.half,
        temporal: !!this.temporal,
        reflection: this.reflections?.mode,
        sampling,
        counters: this.probe,
        colored,
        tinted: bounce.tintedShadows,
        origins,
        deformed: vertexMotion,
        reflectionNormals,
        traceGloss: this.traceGloss,
        extraShadows: stats.lights > 3,
        split,
      };
      const wgsl = visibilityWGSL(this.rays.library, options);
      return split ? { code: wgsl, traceLayout: traceLayout(this.device, bounce, options, groups) } : wgsl;
    };
    return { key, code };
  }

  // The main entry reads motion (28), screen-space depth ranges (37) and
  // optional counters (38) alongside the hit tables. Check both the number
  // of bindings and the size of each table before requesting a pipeline.
  private prepareVisibility(hits: BounceMaterials, groups?: boolean) {
    const limits = this.device.limits;
    const buffers =
      hits.storageBuffers(groups) +
      Number(!!this.temporal) +
      Number(this.reflections?.mode === "screen-first") +
      Number(!!this.probe);
    if (buffers > limits.maxStorageBuffersPerShaderStage || hits.maxBytes > limits.maxStorageBufferBindingSize)
      return false;
    hits.assemble(groups, this.diffuseBounces);
    return true;
  }

  // Share the material decisions with render(), without advancing motion,
  // touching live geometry or recording a hidden render into the app target.
  async compileAsync(scene: THREE.Scene, camera: THREE.Camera) {
    const hits = new BounceMaterials(
      this.renderer,
      this.device,
      t => this.backend.get(t).texture,
      "hardware",
      false,
      false,
      this.hits
    );
    const preview = {
      hits,
      effects: new RayEffects(),
      particles: new ParticlePass(),
      groups: false,
      vertices: new Map<string, () => string>(),
    };
    const stats = emptyStats();
    try {
      const attachments = this.gather(scene, camera, stats, preview);
      if (hits.shadowLayers.overflow || !stats.instances || (!stats.lights && !this.sampling[2] && !this.bounce))
        return;
      if (!this.prepareVisibility(hits, preview.groups)) return;
      const variant = this.variant(
        hits, attachments.origins, stats, attachments.vertexMotion, attachments.reflectionNormals, preview.groups
      );
      await Promise.all([
        this.pipelines.compileAsync(variant.key, variant.code),
        this.particles.compileAsync(preview.particles),
        this.deformations.compileAsync(preview.vertices),
      ]);
    } finally {
      preview.effects.dispose();
      preview.particles.dispose();
      hits.dispose();
    }
  }

  private gather(scene: THREE.Scene, camera: THREE.Camera, stats: HybridStats, preview?: Preview) {
    const view = this.draws.collect(scene, camera, {
      stats,
      preview,
      hits: preview?.hits ?? this.hits,
      effects: preview?.effects ?? this.effects,
      particles: preview?.particles ?? this.particles,
      lights: preview ? [] : this.lights,
      params: preview ? this.params.slice() : this.params,
      inspector: preview ? undefined : this.inspector,
      origins: false,
      vertexMotion: false,
      reflectionNormals: false,
    });
    const { origins, vertexMotion, reflectionNormals } = view;
    if (!preview && (this.origins !== origins || this.vertexMotion !== vertexMotion || this.reflectionNormals !== reflectionNormals)) {
      // Adding or removing a deforming mesh changes only a prepass
      // attachment. Preserve static receivers' independent guide textures.
      if (this.origins !== origins || this.reflectionNormals !== reflectionNormals) this.resetHistory();
      this.reflectionNormals = reflectionNormals;
      this.vertexMotion = vertexMotion;
      this.origins = origins;
      const old = this.gbuffer;
      this.gbuffer = normalTarget(origins, vertexMotion, reflectionNormals);
      this.gbuffer.setSize(old.width, old.height);
      old.dispose();
      this.group = undefined;
    }
    view.hits.layout(this.device.limits.maxStorageBufferBindingSize);
    if (!preview) this.draws.submit(camera, view);
    return view;
  }

  private receives(object: THREE.Object3D, material: THREE.Material) {
    if (this.warmup?.receives(object, material)) return true;
    if ((material as Surface).positionNode) material = this.deformations.source(material);
    return this.draws.receives(object, material);
  }

  private drawNormals: Draw = (object, scene, camera, geometry, material, group, lights, clipping, id) => {
    if (!this.receives(object, material)) return;
    const normal = this.normals.get(
      material,
      geometry,
      Array.isArray((object as THREE.Mesh).material),
      this.temporal?.motion,
      this.hits.discards.has(material),
      this.vertexMotion ? this.deformations.delta(object, material) : undefined,
      this.traceGloss,
      this.reflectionNormals
    );
    const restore = mutePrepassCallbacks(object);
    try {
      if (this.deformations.has(object)) {
        this.deformations.draw(
          this.renderer,
          [object, scene, camera, geometry, material, group, lights, clipping, id],
          normal,
          id ?? "threeRT:normal"
        );
      } else this.renderer.renderObject(object, scene, camera, geometry, normal, group, lights, clipping, id);
    } finally {
      restore?.();
    }
  };

  private prepass(scene: THREE.Scene, camera: THREE.Camera) {
    const { renderer, gbuffer, size } = this;
    const previous = renderer.getRenderTarget();
    const mrt = renderer.getMRT();
    if (previous) size.set(previous.width, previous.height);
    else renderer.getDrawingBufferSize(size);
    if (size.x !== gbuffer.width || size.y !== gbuffer.height) {
      gbuffer.setSize(size.x, size.y);
      for (const output of this.outputs) output.setSize(size.x, size.y, 1);
      this.group = undefined;
      for (const t of this.raw) t.destroy();
      this.raw.length = 0;
      this.chromaRaw?.destroy();
      this.chromaRaw = undefined;
      this.temporal?.resize();
    }
    const { background, backgroundNode } = scene;
    const { autoClear, autoClearColor, autoClearDepth, contextNode } = renderer;
    if (this.dataSource !== contextNode || this.dataVersion !== contextNode.version) {
      const { getOutput, getShadow, getAO, getGI, ...coordinates } = flow(contextNode);
      this.dataContext = context(coordinates);
      this.dataSource = contextNode;
      this.dataVersion = contextNode.version;
    }
    const restore = mutePrepassCallbacks(scene);
    try {
      // Do not run application lighting or color grading on packed data.
      renderer.contextNode = this.dataContext!;
      scene.background = null;
      scene.backgroundNode = null;
      renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = true;
      renderer.setMRT(normalMRT(this.origins, this.vertexMotion, this.reflectionNormals));
      renderer.setRenderTarget(gbuffer);
      this.normals.begin(this.origins, this.vertexMotion);
      renderer.setRenderObjectFunction(this.drawNormals);
      renderer.render(scene, camera);
    } finally {
      restore?.();
      renderer.setRenderObjectFunction(null);
      this.normals.end();
      renderer.setRenderTarget(previous);
      renderer.setMRT(mrt);
      renderer.autoClear = autoClear;
      renderer.autoClearColor = autoClearColor;
      renderer.autoClearDepth = autoClearDepth;
      renderer.contextNode = contextNode;
      scene.background = background;
      scene.backgroundNode = backgroundNode;
    }
  }

  private trace(scene: THREE.Scene, camera: THREE.Camera, stats: HybridStats, color?: GPUTexture) {
    const { rays, device, renderer, backend, uniform, lights, params, position, gbuffer, size } = this;
    const { main: pipeline, indirectLight } = this.prepare(stats);
    const adaptive = stats.raySampling === "adaptive";
    const earlyMotion = adaptive || !!this.reflections?.reuse;
    stats.renderWidth = size.x;
    stats.renderHeight = size.y;
    stats.rayWidth = this.half ? Math.ceil(size.x / 2) : size.x;
    stats.rayHeight = this.half ? Math.ceil(size.y / 2) : size.y;
    this.matrix.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse).toArray(params);
    for (const [i, light] of lights.entries()) {
      if (i >= 3) {
        const at = this.withProjection.length + extraShadowStride * (i - 3);
        const extended = this.projectedParams;
        extended.fill(0, at, at + extraShadowStride);
        extended[at + 16] = this.hits.lightWriter.write(light, extended, at, at + 4, at + 8, at + 12);
        extended[at + 17] = this.hits.shadowLayers.light(light);
        continue;
      }
      params[28 + i] = this.hits.lightWriter.write(light, params, 16 + 4 * i, 40 + 4 * i, 72 + 4 * i, 84 + 4 * i);
    }
    this.sampling[0] = stats.lights;
    this.settings[3] = Math.min(lights.length, 3);
    // Keep the shadow budget independent from a large world-space camera.
    const far = (camera as THREE.PerspectiveCamera).far;
    params[63] = this.secondaryDistance ?? (Number.isFinite(far) ? clamp(far, 1000, 1e8) : 1000);
    if (camera instanceof THREE.OrthographicCamera) {
      camera.getWorldDirection(position).negate().toArray(params, 64);
      params[67] = 0;
    } else {
      camera.getWorldPosition(position).toArray(params, 64);
      params[67] = 1;
    }
    writeEnvironmentTint(params, scene, stats.tracedSky);
    if (this.hits.emissions?.finish()) this.resetHistory();
    // A shadows-only pass has no secondary light list. Still track cuts
    // in the extra layers and restart their rotating half-resolution grid.
    stats.historyFrames = this.temporal?.prepare(
      params, scene, camera, renderer.getRenderTarget(),
      lights.length > 3 ? lights.slice(0, 3) : lights,
      !this.bounce && lights.length > 3 ? lights : this.hits.sceneLights
    ) ?? 0;
    const reflections = this.reflections;
    if (this.bounceSamples[1]) stats.reflectionMode = reflections?.mode ?? "hardware";
    if (reflections?.reuse) {
      if (color !== reflections.color) this.group = undefined;
      reflections.color = color;
      const medium = this.hits.media.fog || this.hits.media.count > 0;
      stats.reflectionHistoryReason = reflections.historyBlocker(color, stats.historyFrames, medium);
      stats.reflectionHistory = stats.reflectionHistoryReason === null;
      this.bounceSamples[3] = stats.reflectionHistory ? 1 : 0;
    }
    const projected = reflections?.reuse || this.hits.projectedLighting;
    if (projected)
      this.matrix
        .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        .toArray(this.projectedParams, params.length);
    device.queue.writeBuffer(uniform, 0, lights.length > 3 ? this.projectedParams : projected ? this.withProjection : params);
    // A joint provider receives noisy lighting and handles its own history.
    // Half-rate tracing still needs the edge-aware expansion to render size.
    const joint = !!this.temporal?.joint;
    const resolve = joint && !this.half ? undefined : this.resolve;
    if (!this.group || rays.version !== this.sceneVersion || joint !== this.joint) {
      this.joint = joint;
      const depth = backend.get(gbuffer.depthTexture!).texture;
      const shared: GPUBindGroupEntry[] = [
        { binding: 1, resource: depth.createView() },
        { binding: 2, resource: backend.get(gbuffer.texture).texture.createView() },
        { binding: 4, resource: { buffer: uniform } },
      ];
      if (this.temporal) shared.push({ binding: 28, resource: { buffer: this.temporal.motion.rows.buffer! } });
      const trace: GPUBindGroupEntry[] = [...shared, { binding: 0, resource: rays as unknown as GPUBindingResource }];
      const filter: GPUBindGroupEntry[] = [...shared];
      if (this.origins) trace.push({ binding: 51, resource: backend.get(gbuffer.textures[1]).texture.createView() });
      if (this.reflectionNormals) {
        const guide = gbuffer.textures.at(-1)!;
        const entry = { binding: reflectionNormalBinding, resource: backend.get(guide).texture.createView() };
        trace.push(entry);
        shared.push(entry);
      }
      this.hits.bind(trace);
      for (const [i, t] of this.outputs.entries()) {
        renderer.initTexture(t);
        this.outputTextures[i] = backend.get(t).texture;
      }
      if (this.vertexMotion)
        shared.push({
          binding: motionBinding,
          resource: backend.get(gbuffer.textures[1 + Number(this.origins)]).texture.createView(),
        });
      const targets = this.temporal?.bind(device, shared, this.outputTextures, adaptive) ?? this.outputTextures;
      reflections?.bind(trace, depth, this.temporal?.velocity);
      if (adaptive && !reflections?.reuse) trace.push({ binding: 32, resource: this.temporal!.velocity!.createView() });
      if (this.probe) trace.push({ binding: counterBinding, resource: { buffer: this.probe.buffer } });
      for (const [i, texture] of targets.entries()) {
        const output = texture.createView();
        const binding = [3, 7, 8][i];
        if (resolve) {
          this.raw[i] ??= device.createTexture({
            size: [stats.rayWidth, stats.rayHeight],
            format: i === 0 ? "rgba8unorm" : "rgba16float",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
          });
          filter.push({ binding, resource: output }, { binding: binding + 2, resource: this.raw[i].createView() });
        }
        trace.push({ binding, resource: resolve ? this.raw[i].createView() : output });
      }
      if (this.colored) {
        this.chroma.setSize(size.x, size.y, this.shadowLayers);
        renderer.initTexture(this.chroma);
        let target = backend.get(this.chroma).texture;
        if (resolve) {
          this.chromaRaw ??= device.createTexture({
            size: [stats.rayWidth, stats.rayHeight, this.shadowLayers],
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
          });
          filter.push(
            { binding: 48, resource: target.createView({ dimension: "2d-array" }) },
            { binding: 49, resource: this.chromaRaw.createView({ dimension: "2d-array" }) }
          );
          target = this.chromaRaw;
        }
        trace.push({ binding: 48, resource: target.createView({ dimension: "2d-array" }) });
      }
      this.filterGroup = resolve
        ? device.createBindGroup({ layout: resolve.getBindGroupLayout(0), entries: filter })
        : undefined;
      this.group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: trace,
      });
      this.sceneVersion = rays.version;
    }
    const encoder = device.createCommandEncoder();
    stats.deformationUploadBytes += this.deformations.updateFaces(encoder, this.hits);
    const dispatch = (p: GPUComputePipeline, group: GPUBindGroup, width: number, height: number) => {
      const compute = encoder.beginComputePass();
      compute.setPipeline(p);
      compute.setBindGroup(0, group);
      compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      compute.end();
    };
    reflections?.encode(encoder, stats.reflectionHistory);
    if (this.probe) encoder.clearBuffer(this.probe.buffer);
    if (earlyMotion) this.temporal!.reprojectFirst(encoder, size.x, size.y);
    dispatch(pipeline, this.group, stats.rayWidth, stats.rayHeight);
    if (indirectLight) dispatch(indirectLight, this.group, stats.rayWidth, stats.rayHeight);
    if (resolve && this.filterGroup) dispatch(resolve, this.filterGroup, size.x, size.y);
    this.temporal?.encode(encoder, this.outputTextures, earlyMotion);
    device.queue.submit([encoder.finish()]);
  }

  private context(original: Context) {
    const hadShadows = this.renderer.shadowMap.enabled;
    const tracedEnvironment = this.params[96] !== 0;
    const media = this.hits.media;
    const key = [
      original.version,
      hadShadows,
      tracedEnvironment,
      media.cameraCount,
      this.colored,
      ...this.lights.map(l => l.id),
    ].join(",");
    if (!this.lighting || original !== this.previousContext || this.lightKey !== key) {
      const [mask, diffuse, specular] = this.outputs.map(t => textureLoad(t, ivec2(screenCoordinate)));
      const traceSky = !!this.diffuseBounces && tracedEnvironment;
      const traceSpecular = traceSky && !!this.bounceSamples[1];
      const lights = this.shadows ? this.lights.slice() : [];
      const channels = [mask.r, mask.g, mask.b].map((energy, i) => {
        if (!this.colored || i >= lights.length) return vec3(energy);
        // Keep existing temporal filtering for each light's energy. Apply
        // spatially filtered chromaticity only to the corresponding light.
        const rgb = textureLoad(this.chroma, ivec2(screenCoordinate)).depth(int(i));
        const ratio = rgb.rgb.div(rgb.a.max(1 / 255));
        return rgb.a.greaterThan(0).select(ratio, vec3(1)).mul(energy);
      });
      // The RGB of each extra layer is already visibility, including
      // shadow intensity. Only the first three need temporal energy.
      for (let i = 3; i < lights.length; i++)
        channels.push(textureLoad(this.chroma, ivec2(screenCoordinate)).depth(int(i)).rgb);
      // r187 merges nested contexts by key, without chaining the callbacks.
      // Compose renderer hooks explicitly. Material-local hooks still win.
      const hooks = flow(original);
      const accepts = (b: Builder) =>
        this.receives(b.object, b.material) &&
        !b.material.transparent &&
        !(b.material as THREE.MeshBasicMaterial).isMeshBasicMaterial &&
        !(b.material as THREE.MeshBasicNodeMaterial).isMeshBasicNodeMaterial;
      this.lighting = context({
        ...hooks,
        ...(this.bounce && {
          getGI(input: THREE.Node<"vec3"> | null, builder: Builder) {
            if (hooks.getGI) input = hooks.getGI(input, builder);
            if (!accepts(builder)) return input;
            // Three multiplies all indirect diffuse by AO. The traced term
            // has already accounted for visibility at both ends.
            let gi = diffuse.rgb.div(mask.a.max(0.01));
            if (traceSky) {
              const mat = builder.material as THREE.MeshStandardMaterial & THREE.MeshStandardNodeMaterial;
              if (mat.envMap || mat.envNode || builder.scene.environmentNode) return input;
              if (mat.isMeshStandardMaterial) {
                // getGI runs before LightingContextNode exists. Defer this
                // replacement until the environment has registered its lobes.
                const traced = gi;
                gi = Fn((b) => {
                  const ctx = b.context as unknown as { iblIrradiance: THREE.Node<"vec3">; radiance: THREE.Node<"vec3"> };
                  ctx.iblIrradiance.assign(traced);
                  // Hits and misses now sample the same lobe. Subtracting
                  // unfiltered sky from a different PMREM lobe leaves bright
                  // seams. Let Three apply its material BRDF once, here.
                  if (traceSpecular) ctx.radiance.assign(specular.rgb.max(0));
                  return vec3(0);
                })();
              }
            }
            return input ? input.add(gi) : gi;
          },
          getOutput(input: THREE.Node<"vec4">, builder: Builder) {
            const mat = builder.material as THREE.MeshStandardMaterial & THREE.MeshStandardNodeMaterial;
            const finish = (color: THREE.Node<"vec4">) => {
              const lit = media.camera(color, builder.object, mat, builder.camera);
              const result = hooks.getOutput ? hooks.getOutput(lit, builder) : lit;
              // r187 resolves the shared output variable *before* getOutput.
              // With a custom outputNode, Three itself performs this write.
              if (builder.renderer.getMRT() && !mat.outputNode && result !== input) output.assign(result);
              return result;
            };
            if (
              traceSpecular ||
              !accepts(builder) ||
              !mat.isMeshStandardMaterial ||
              mat.envMap ||
              mat.envNode ||
              (builder.scene?.environment && !tracedEnvironment)
            )
              return finish(input);
            const grazing = normalView.dot(positionViewDirection).saturate().oneMinus().pow(5);
            const f0 = specularColorBlended as unknown as THREE.Node<"vec3">;
            const fresnel = f0.add(f0.oneMinus().mul(grazing));
            let response = fresnel.mul(roughness.oneMinus());
            const physical = builder.material as Surface;
            if (physical.clearcoat > 0 || physical.clearcoatNode) {
              // Reuse the physical material's resolved coat, including its
              // maps and TSL. Three already evaluated its direct lighting.
              const edge = clearcoatNormalView.dot(positionViewDirection).saturate().oneMinus().pow(5);
              const weight = clearcoat.saturate().mul(edge.mul(0.96).add(0.04));
              response = response.mul(weight.oneMinus()).add(weight.mul(clearcoatRoughness.oneMinus()));
            }
            return finish(vec4(input.rgb.add(specular.rgb.mul(response)).max(0), input.a));
          },
        }),
        getShadow(source: Shadow, builder: Builder) {
          const { light, baseColorNode, shadowColorNode } = source;
          const i = lights.indexOf(light);
          // Replace only this light's visibility. Do not multiply the final
          // image, other lights, emissive surfaces or the sky by a shadow.
          if (i < 0 || !accepts(builder)) {
            if (!hadShadows) return baseColorNode;
            return hooks.getShadow ? hooks.getShadow(source, builder) : shadowColorNode;
          }
          // r187 invokes the receive hook after shadow intensity and
          // transmission. Keep its TSL in the camera graph (per light).
          const m = builder.material as THREE.Material & {
            receivedShadowNode?: (shadow: THREE.Node<"vec3">) => THREE.Node<"vec3">;
          };
          const lit = baseColorNode.mul(
            typeof m.receivedShadowNode === "function" ? vec3(m.receivedShadowNode(channels[i])) : channels[i]
          );
          // A built-in or application shadow context expects the analytic
          // light as input. Keep its cached raster shadow intact.
          if (!hooks.getShadow) return lit;
          const view = Object.create(source, { shadowColorNode: { value: lit } }) as Shadow;
          return hooks.getShadow(view, builder);
        },
        getAO(input: THREE.Node<"float"> | null, builder: Builder) {
          if (hooks.getAO) input = hooks.getAO(input, builder);
          return !accepts(builder) ? input : input ? input.mul(mask.a) : mask.a;
        },
      });
      this.lightKey = key;
      this.previousContext = original;
    }
    return this.lighting;
  }

  viewIssue(camera: THREE.Camera): RasterReason | null {
    const { renderer } = this;
    const target = renderer.getRenderTarget();
    // Validate the receiver target, including pass nodes with extra outputs.
    if (
      target &&
      ((target.textures.length !== 1 && !renderer.getMRT()) ||
        target.depth !== 1 ||
        target.scissorTest ||
        (target.texture as THREE.CubeTexture).isCubeTexture ||
        renderer.getActiveCubeFace() ||
        renderer.getActiveMipmapLevel())
    )
      return "target";
    const v = target ? target.viewport : renderer.getViewport(this.viewport);
    const size = target ? this.size.set(target.width, target.height) : renderer.getSize(this.size);
    if (v.x || v.y || v.z !== size.x || v.w !== size.y || !size.x || !size.y) return "viewport";
    if (camera instanceof THREE.ArrayCamera) return "camera";
    return null;
  }

  render(scene: THREE.Scene, camera: THREE.Camera, stats: HybridStats): RasterReason | null {
    const { renderer } = this;
    this.gather(scene, camera, stats);
    if (this.hits.shadowLayers.overflow) return "shadow-layers";
    if (!stats.instances) {
      this.rays.build(); // release slots when the last eligible object disappears
      stats.instanceUpdates = this.rays.changes;
      return "no-geometry";
    }
    if (!stats.lights && !this.sampling[2] && !this.bounce) return "no-effects";
    if (
      this.temporal &&
      (!this.temporal.motion.fits || this.temporal.motion.rows.bytes > this.device.limits.maxStorageBufferBindingSize)
    )
      return "storage-limit";
    if (!this.prepareVisibility(this.hits)) return "storage-limit";
    // A loader can add materials between compileAsync and the first draw.
    // Only defer when a subsequent frame can actually consume the result.
    if (this.backgroundCompile && renderer.getAnimationLoop?.()) {
      const variant = this.variant(this.hits, this.origins, stats);
      const reason = this.pipelines.defer(variant.key, variant.code, this.draws.frame);
      if (reason) return reason;
    }
    stats.bounce = !!this.bounce;
    stats.diffuseBounces = this.bounceSamples[0] ? this.diffuseBounces ?? 1 : 0;
    stats.tracedSky = !!this.diffuseBounces && this.params[96] !== 0;
    if (this.particles.active) {
      const version = this.hits.version;
      this.particles.dispatch(this.hits.prepareParticles(this.device));
      if (version !== this.hits.version) this.group = undefined;
      stats.computedParticles = this.particles.dispatched;
      stats.particleUploadBytes = this.particles.bytes;
    }
    this.deformations.dispatch();
    stats.deformedVertices = this.deformations.dispatched;
    stats.deformationUploadBytes = this.deformations.bytes;
    const builds = this.rays.build();
    stats.blasBuilds = Math.max(0, builds);
    stats.blasRefits = this.rays.blasRefits ?? 0;
    stats.blasRebuilds = stats.blasBuilds - stats.blasRefits;
    stats.blasReused = (this.rays.blasCount ?? stats.blasBuilds) - stats.blasBuilds;
    stats.tlasRefit = this.rays.tlasRefit ?? false;
    stats.instanceUpdates = this.rays.changes;
    stats.tlasBuilt = builds >= 0 && this.rays.blasCount !== 0;
    const draw = (color?: GPUTexture) => this.draw(scene, camera, stats, color);
    if (this.reconstruction) {
      this.reconstruction.render(
        camera,
        this.gbuffer,
        this.temporal,
        this.outputTextures,
        stats,
        draw,
        this.hits.media.fog || this.hits.media.count > 0
      );
    } else {
      draw();
    }
    this.draws.commit();
    return null;
  }

  // Auxiliary and primary cameras can use identical attachment formats and
  // lighting. Keep their render objects apart so switching the lighting
  // context does not tear down both sets of uniforms and shaders every frame.
  private drawLit: Draw = (object, scene, camera, geometry, material, group, lights, clipping, id) => {
    if (this.deformations.has(object)) {
      const visual = this.inspector?.visual;
      const output = visual ? this.inspector!.color(object, material) : material;
      const pass = visual ? "threeRT:coverage" : "threeRT:lit";
      this.deformations.draw(
        this.renderer,
        [object, scene, camera, geometry, material, group, lights, clipping, id],
        output,
        id == null ? pass : pass + ":" + id
      );
      return;
    }
    if (this.inspector?.visual) {
      this.renderer.renderObject(
        object,
        scene,
        camera,
        geometry,
        this.inspector.color(object, material),
        group,
        lights,
        clipping,
        "threeRT:coverage"
      );
      return;
    }
    const pass = this.receives(object, material) ? "threeRT:lit" : "threeRT:raster";
    this.renderer.renderObject(
      object,
      scene,
      camera,
      geometry,
      material,
      group,
      lights,
      clipping,
      id == null ? pass : pass + ":" + id
    );
  };

  private draw(scene: THREE.Scene, camera: THREE.Camera, stats: HybridStats, color?: GPUTexture) {
    const { renderer } = this;
    this.prepass(scene, camera);
    this.trace(scene, camera, stats, color);
    const original = renderer.contextNode;
    const enabled = renderer.shadowMap.enabled;
    try {
      renderer.contextNode = this.context(original);
      const before = this.warmup?.prepared ?? 0;
      renderer.setRenderObjectFunction(
        this.warmup && !this.inspector?.visual ? this.warmup.wrap(scene, camera, this.drawLit, true) : this.drawLit
      );
      if (stats.lights) renderer.shadowMap.enabled = true;
      renderer.render(scene, camera);
      stats.prewarmedDraws = (this.warmup?.prepared ?? 0) - before;
      stats.active = true;
    } finally {
      renderer.setRenderObjectFunction(null);
      renderer.contextNode = original;
      renderer.shadowMap.enabled = enabled;
    }
  }

  resetHistory() {
    this.temporal?.reset();
    this.reconstruction?.reset();
  }

  dispose() {
    this.pipelines.dispose();
    this.probe?.buffer.destroy();
    this.reflections?.dispose();
    this.reconstruction?.dispose();
    this.temporal?.dispose();
    this.outputTextures.length = 0;
    this.chroma.dispose();
    this.chromaRaw?.destroy();
    this.rays.destroy();
    this.deformations.dispose();
    this.effects.dispose();
    this.particles.dispose();
    this.draws.dispose();
    this.gbuffer.dispose();
    this.normals.dispose();
    for (const t of this.outputs) t.dispose();
    this.uniform.destroy();
    for (const t of this.raw) t.destroy();
    this.hits.dispose();
    this.lights.length = 0;
    this.group = undefined;
    this.filterGroup = undefined;
  }
}
