// Loaded exclusively by --cpu-profile, before the page. Time calls from
// their JS side so that the reported upper estimate includes JSC dispatch.
// Native timers separate argument reads from command replay and BLAS/TLAS work.
(() => {
  const { gpu, sys } = __native;
  const now = sys.now;
  let values, sceneStart, inCalls;
  let phase, phaseStart, phaseNative;
  function enter(next) {
    const t = now(), native = values.nativeMs, previous = phase;
    if (phase) {
      // Exclusive JS wall time. Deduct the native WebGPU calls made inside
      // this scope and pause the parent while a nested view is drawn.
      const js = t - phaseStart - (native - phaseNative);
      values.phases[phase] = (values.phases[phase] ?? 0) + js;
    }
    phase = next;
    phaseStart = t;
    phaseNative = native;
    return previous;
  }
  sys.beginCpuSample = () => {
    values = { calls: 0, bulkCalls: 0, textureCalls: 0, nativeMs: 0, bulkMs: 0, rayCallMs: 0,
      sceneMs: 0, nestedMs: 0, views: 0, phases: {}, nodeBuilds: {}, draws: 0, lists: 0 };
    phase = null;
    sceneStart = null;
  };
  sys.takeCpuSample = () => JSON.stringify(values);
  sys.beginCpuSample();
  for (const name of Object.keys(gpu)) {
    const original = gpu[name];
    if (typeof original !== "function") continue;
    const bulk = ["finish", "writeBuffer", "buildRayScene", "submit"].includes(name);
    const tex = name === "writeTexture" || name === "copyExternal";
    gpu[name] = function () {
      const start = now();
      const result = original.apply(this, arguments);
      const elapsed = now() - start;
      values.nativeMs += elapsed;
      values.calls++;
      if (bulk) {
        values.bulkMs += elapsed;
        values.bulkCalls++;
        if (name === "buildRayScene") values.rayCallMs += elapsed;
      }
      if (tex) values.textureCalls++;
      return result;
    };
  }
  // Instrument only the profiled page. Avoid work on each mesh or TSL node.
  const hooked = new WeakSet();
  function time(object, method, stage) {
    const fn = object[method];
    if (typeof fn !== "function") return;
    object[method] = function () {
      const next = typeof stage === "string" ? stage : stage(this, arguments);
      const parent = enter(next);
      try { return fn.apply(this, arguments); }
      finally { enter(parent); }
    };
  }
  function watchLists(pipeline) {
    if (!pipeline || hooked.has(pipeline)) return;
    hooked.add(pipeline);
    // Three r187 brackets projection with these two calls. Instrumenting
    // project() itself would visit every child recursively.
    const begin = pipeline.beginRenderList, end = pipeline.finishRenderList;
    if (!begin || !end) return;
    const parents = new WeakMap();
    pipeline.beginRenderList = function (list) {
      values.lists++;
      parents.set(list, enter((phase ?? "outside") + ".list"));
      return begin.apply(this, arguments);
    };
    pipeline.finishRenderList = function (list) {
      try { return end.apply(this, arguments); }
      finally { enter(parents.get(list)); parents.delete(list); }
    };
  }
  // r187 creates a builder only on a node-program cache miss. Record
  // synchronous TSL generation inside the enclosing draw. These times
  // are subsets of phases, never extra buckets in the frame partition.
  function watchBuilders(nodes) {
    if (!nodes || hooked.has(nodes)) return;
    const create = nodes._createNodeBuilder;
    if (typeof create !== "function") return;
    hooked.add(nodes);
    nodes._createNodeBuilder = function (renderObject, material) {
      const builder = create.apply(this, arguments);
      const build = builder.build;
      if (typeof build !== "function") return builder;
      builder.build = function () {
        const key = phase ?? "outside";
        const native = values.nativeMs;
        const t = now();
        try { return build.apply(this, arguments); }
        finally {
          const ms = now() - t - (values.nativeMs - native);
          const b = values.nodeBuilds[key] ??= { count: 0, ms: 0, peakMs: 0 };
          b.count++;
          b.ms += ms;
          if (ms >= b.peakMs) {
            b.peakMs = ms;
            b.object = renderObject.object?.name || renderObject.object?.type;
            b.material = material.name || material.type;
            b.materialId = material.id;
          }
        }
      };
      return builder;
    };
  }
  sys.profileRenderer = (renderer) => {
    if (hooked.has(renderer)) return;
    hooked.add(renderer);
    time(renderer, "render", (r, args) => {
      watchLists(r.drawingPipeline);
      watchBuilders(r._nodes);
      if (phase === "prepass") return phase;
      if (!args[0]?.isScene) return "post";
      const target = r.getRenderTarget();
      if (!target || target.texture?.userData?.threeRTMainView) return "primary";
      return target.texture?.isCubeTexture ? "probe" : "auxiliary";
    });
    time(renderer, "_renderObjects", (_, args) => {
      values.draws += args[0]?.length ?? 0;
      return (phase ?? "outside") + ".draw";
    });
    time(renderer, "compute", "compute");
  };
  gpu.profileHybrid = pass => {
    sys.profileRenderer(pass.renderer);
    time(pass, "gather", "gather");
    time(pass, "prepass", "prepass");
    time(pass, "trace", "trace");
    time(pass, "prepare", "prepare");
    time(pass, "render", "hybrid");
  };
  // A scene gather can itself call into native WebGPU, including the
  // synchronous TLAS encoding. Record that subset to avoid double counting.
  gpu.profileScene = begin => {
    if (begin) {
      sceneStart = now();
      inCalls = values.nativeMs;
    } else if (sceneStart !== null) {
      values.sceneMs += now() - sceneStart;
      values.nestedMs += values.nativeMs - inCalls;
      values.views++;
      sceneStart = null;
    }
  };
})();
