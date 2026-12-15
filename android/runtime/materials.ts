// Translate a useful subset of Three r187 ShaderMaterial at program construction.
// No per-frame scene walk, second renderer, source evaluation, or game-specific shaders.
import GLSLDecoder from "three/addons/transpiler/GLSLDecoder.js";

type Env = Map<string, any>;
type Stats = {
  shaders: number;
  patches: number;
  sprites: number;
  fallbacks: number;
  reasons: string[];
};
type Program = { vertexShader: string; fragmentShader: string; uniforms: Record<string, any> };
type State = {
  renderer: any;
  T: any;
  THREE: any;
  catalog: boolean;
  compactChoices: boolean;
  stats: Stats;
  variants: WeakMap<object, string>;
  patches: WeakMap<object, { version: number; shader: Program }>;
};
const installed = new WeakMap<object, State>();

export function materialStats(renderer: any): Stats | undefined {
  const stats = installed.get(renderer)?.stats;
  if (stats) return { ...stats, reasons: stats.reasons.slice() };
}

const operators = new Map(Object.entries({
  "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod",
  ">": "greaterThan", "<": "lessThan", "==": "equal", "!=": "notEqual",
  ">=": "greaterThanEqual", "<=": "lessThanEqual", "&&": "and", "||": "or",
  "&": "bitAnd", "|": "bitOr", "^": "bitXor", "<<": "shiftLeft", ">>": "shiftRight",
}));
const functions = new Set((
  "float int uint bool vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 mat2 mat3 mat4 " +
  "abs acos asin atan ceil clamp cos cross degrees distance dot exp exp2 floor fract fwidth " +
  "inverse inverseSqrt length log log2 max min mix mod normalize pow radians reflect refract " +
  "round saturate sign sin smoothstep sqrt step tan transpose dFdx dFdy"
).split(" "));
const swizzle = /^(?:[xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/;
const assignment = /^(?:=|[+\-*/%]=)$/;
const uniforms = /\b(uniform|varying|attribute|in|out)\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;{}]+);/g;
class Unsupported extends Error {}

function field(node: any, key: string) {
  if (!swizzle.test(key) || !node?.[key]?.isNode) throw new Unsupported("unsupported swizzle");
  return node[key];
}

// Conservative dataflow interpreter. Build nodes immediately so an unsupported operation
// can fall back before NodeBuilder compiles the material. The AST never executes as JS.
class Graph {
  T: any;
  scope: Env;
  steps = 0;
  discarded: any;
  compactChoices: boolean;
  constructor(T: any, env: Env, compactChoices = false) {
    this.T = T;
    this.scope = env;
    this.compactChoices = compactChoices;
  }

  select(condition: any, yes: any, no: any) {
    const choice = this.T.select(condition, yes, no);
    // Each iteration of a translated loop can read a value from the previous
    // branch. Building that value again inside both arms duplicates sampling
    // and arithmetic exponentially. Materialize each pure choice once. r187
    // needs an explicit variable for a choice shared by multiple expressions.
    return this.compactChoices ? choice.uniformFlow().toVar() : choice;
  }

  lookup(path: string) {
    const [name, ...fields] = path.split(".");
    if (!this.scope.has(name)) throw new Unsupported("unbound " + name);
    return fields.reduce(field, this.scope.get(name));
  }

  call(name: string, args: any[]) {
    const T = this.T;
    if (functions.has(name) && typeof T[name] === "function") return T[name](...args);
    if (name === "array") return args;
    const [tex, uv, lod] = args;
    if (name === "textureSize") return T.ivec2(T.textureSize(tex, uv));
    if (name === "texture2D" || name === "texture" || name === "textureLod" || name === "texelFetch") {
      // Framebuffer textures have opposite Y origins in GL and WebGPU. Uploaded
      // textures already use Three's unpack convention and need no conversion.
      const flip = tex.value?.isRenderTargetTexture || tex.value?.isFramebufferTexture || tex.value?.isDepthTexture;
      if (name === "texelFetch") {
        const pixel = flip ? uv.setY(T.int(T.textureSize(tex, lod).y).sub(1).sub(uv.y)) : uv;
        return tex.load(pixel).level(lod);
      }
      const result = tex.sample(flip ? uv.flipY() : uv);
      if (name === "textureLod") return result.level(lod);
      return lod ? result.bias(lod) : result;
    }
    throw new Unsupported("call " + name);
  }

  expr(n: any): any {
    if (++this.steps > 4096) throw new Unsupported("expression limit");
    const T = this.T;
    if (n.isNumber) {
      const value = Number(n.value.replace(/[fu]$/i, ""));
      if (!Number.isFinite(value)) throw new Unsupported("invalid numeric literal");
      return n.type === "int" ? T.int(value) : T.float(value);
    }
    if (n.isAccessor) return this.lookup(n.property);
    if (n.isAccessorElements) {
      let value = this.expr(n.object);
      for (const elem of n.elements) {
        if (elem.isStaticElement) value = field(value, elem.value.property);
        else {
          const index = this.expr(elem.value);
          if (Array.isArray(value)) {
            if (!index?.isConstNode || !value[index.value]) throw new Unsupported("dynamic array index");
            value = value[index.value];
          } else value = value.element(index);
        }
      }
      return value;
    }
    if (n.isFunctionCall) return this.call(n.name, n.params.map((v: any) => this.expr(v)));
    if (n.isTernary) return this.select(this.expr(n.cond), this.expr(n.left), this.expr(n.right));
    if (n.isUnary) {
      const v = this.expr(n.expression);
      if (n.type === "-") return T.negate(v);
      if (n.type === "!") return T.not(v);
      if (n.type === "+") return v;
    }
    if (n.isOperator) {
      const op = operators.get(n.type);
      if (op) return T[op](this.expr(n.left), this.expr(n.right));
    }
    throw new Unsupported("unsupported expression");
  }

  assign(stmt: any) {
    if (!stmt.left.isAccessor) throw new Unsupported("indexed assignment");
    const [name, key, extra] = stmt.left.property.split(".");
    let rhs = this.expr(stmt.right);
    if (stmt.type !== "=") {
      const op = operators.get(stmt.type[0])!;
      rhs = this.T[op](this.expr(stmt.left), rhs);
    }
    if (key) {
      if (extra || !swizzle.test(key)) throw new Unsupported("nested assignment");
      rhs = this.lookup(name)["set" + key.toUpperCase()](rhs);
    }
    this.scope.set(name, rhs);
  }

  loop(stmt: any) {
    const { initialization: start, condition: cond, afterthought: after } = stmt;
    if (!start?.isVariableDeclaration || !start.value?.isNumber || cond?.left?.property !== start.name ||
        !cond.right?.isNumber || !["<", "<="].includes(cond.type) ||
        after?.type !== "++" || after.expression?.property !== start.name)
      throw new Unsupported("dynamic loop");
    const stop = Number(cond.right.value) + (cond.type === "<=" ? 1 : 0);
    const first = Number(start.value.value);
    if (!Number.isInteger(first) || !Number.isInteger(stop) || stop - first > 16) throw new Unsupported("loop limit");
    for (let i = first; i < stop; i++) {
      this.scope.set(start.name, this.T.int(i));
      this.run(stmt.body);
    }
    this.scope.delete(start.name);
  }

  branch(stmt: any, rest: any[]) {
    const T = this.T;
    const test = this.expr(stmt.cond);
    const before = this.scope;
    const previous = this.discarded;
    const yes = this.scope = new Map(before);
    this.run(stmt.body.concat(rest));
    const reject = this.discarded;
    this.discarded = previous;
    const no = this.scope = new Map(before);
    const alt = stmt.elseConditional;
    this.run((alt ? alt.cond ? [alt] : alt.body : []).concat(rest));
    if (reject !== this.discarded) this.discarded = this.select(test, reject ?? T.bool(false), this.discarded ?? T.bool(false));
    this.scope = before;
    for (const [k, v] of yes) {
      if (no.has(k)) before.set(k, v === no.get(k) ? v : this.select(test, v, no.get(k)));
    }
  }

  run(body: any[]) {
    for (let i = 0; i < body.length; i++) {
      const stmt = body[i];
      if (stmt.isComment || stmt.isUniform || stmt.isVarying) continue;
      if (stmt.isVariableDeclaration) {
        for (let d = stmt; d; d = d.next) this.scope.set(d.name, d.value ? this.expr(d.value) : this.call(d.type, []));
      } else if (stmt.isOperator && assignment.test(stmt.type)) this.assign(stmt);
      else if (stmt.isFor) this.loop(stmt);
      else if (stmt.isDiscard) this.discarded = this.T.bool(true);
      else if (stmt.isReturn && !stmt.value) return;
      else if (stmt.isConditional && stmt.cond?.property === "true") this.run(stmt.body);
      else if (stmt.isConditional) {
        // Early returns (mostly full-screen effects) only run the tail along live paths.
        const returns = stmt.body.some((s: any) => s.isReturn);
        this.branch(stmt, returns ? body.slice(i + 1) : []);
        if (returns) return;
      } else throw new Unsupported("unsupported statement");
    }
  }

  compile(source: string) {
    const decoder = new GLSLDecoder();
    // The decoder's default gl_FragCoord polyfill assumes normalized coordinates.
    (decoder as any).keywords = [];
    // Standalone scopes from chunk injections are otherwise parsed as array
    // literals by r187. A constant condition keeps the block's statements intact.
    const program: any = decoder.parse(source.replace(/([;{}])\s*\{/g, "$1 if(true){"));
    for (const stmt of program.body) {
      if (stmt.isFunctionDeclaration) {
        if (stmt.name === "main") return this.run(stmt.body);
      } else this.run([stmt]);
    }
    throw new Unsupported("missing main");
  }
}

// Only request injection sites the native node materials can represent. Keep Three's
// lighting, alpha test, fog and tone mapping in its normal material implementation.
const vertexTemplate = "#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}";
const fragmentTemplate = "#include <common>\nvoid main() {\n#include <color_fragment>\n#include <normal_fragment_maps>\n#include <emissivemap_fragment>\n}";

function program(state: State, material: any): Program {
  if (material.isShaderMaterial) return material;
  const cached = state.patches.get(material);
  if (cached && cached.version === material.version) return cached.shader;
  const shader = { vertexShader: vertexTemplate, fragmentShader: fragmentTemplate, uniforms: Object.create(null) };
  material.onBeforeCompile(shader, state.renderer);
  state.patches.set(material, { version: material.version, shader });
  return shader;
}

function uniform(state: State, material: any, name: string, type: string, index?: number) {
  const T = state.T;
  // Three shares programs across materials. Always use the *current* draw's
  // uniforms, including changes made between two renders of a ping-pong pass.
  function value(current: any) {
    const data = program(state, current).uniforms[name]?.value;
    return index === undefined ? data : data?.[index];
  }
  const first = value(material);
  if (type === "sampler2D") {
    const node = T.uniformTexture(first ?? undefined).setUpdateMatrix(false);
    const empty = first ? undefined : node.value;
    return node.onObjectUpdate((frame: any) => value(frame.material) ?? empty);
  }
  if (!functions.has(type) || first == null) throw new Unsupported("uniform " + type);
  return T.uniform(first, first.isColor ? "color" : type).onObjectUpdate((frame: any) => value(frame.material));
}

function compile(state: State, material: any, node: any, shader: Program, sprites: boolean) {
  const T = state.T;
  const symbols: Env = new Map(Object.entries({
    true: T.bool(true), false: T.bool(false), PI: T.float(Math.PI),
    gl_InstanceID: T.instanceIndex, gl_VertexID: T.vertexIndex, gl_FrontFacing: T.frontFacing,
    gl_FragCoord: T.vec4(T.screenCoordinate.x, T.screenSize.y.sub(T.screenCoordinate.y), T.depth, 1),
    position: sprites ? T.attribute("trtPosition", "vec3") : T.positionLocal,
    gl_PointCoord: sprites ? T.uv().flipY() : T.vec2(0.5),
    transformed: T.positionLocal, normal: T.normalLocal, uv: T.uv(), color: T.vertexColor(),
    modelViewMatrix: T.modelViewMatrix, projectionMatrix: T.cameraProjectionMatrix,
    modelMatrix: T.modelWorldMatrix, viewMatrix: T.cameraViewMatrix,
    normalMatrix: T.modelNormalMatrix, cameraPosition: T.cameraPosition,
    // setupPosition has already transformed positionLocal and normalLocal.
    instanceMatrix: T.mat4(), instanceColor: T.instanceColor,
  }));
  const stage = (source: string, vertex: boolean): [string, string[]] => {
    if (source.length > 65536) throw new Unsupported("source limit");
    let src = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
      .replace(/\bprecision\s+\w+\s+\w+;/g, "")
      .replace(/#include\s*<(\w+)>/g, (_, chunk: string) => {
        if (!/^(common|begin_vertex|project_vertex|color_fragment|normal_fragment_maps|emissivemap_fragment|tonemapping_fragment|colorspace_fragment)$/.test(chunk))
          throw new Unsupported("chunk " + chunk);
        return "";
      });
    for (const [key, value] of Object.entries(material.defines ?? {})) {
      if (/^\w+$/.test(key) && typeof value === "number") src = src.replace(new RegExp("\\b" + key + "\\b", "g"), String(value));
    }
    if (/#\s*(?:if|elif|include|pragma)\b/.test(src)) throw new Unsupported("preprocessor directive");
    if (/#\s*ifn?def\b/.test(src)) {
      let defines = state.variants.get(material) ?? "";
      for (const [key, value] of Object.entries(material.defines ?? {})) {
        if (/^[A-Z_]\w*$/.test(key) && value !== false) defines += "#define " + key + " 1\n";
      }
      src = (new GLSLDecoder() as any).preprocess(defines + src);
    }
    const outputs: string[] = [];
    src = src.replace(uniforms, (_, d: string, type: string, names: string) => {
      for (const field of names.split(",")) {
        const key = field.trim().match(/^(\w+)(?:\s*\[\s*(\d+)\s*\])?$/);
        if (!key) throw new Unsupported("declaration");
        const [, name, size] = key;
        if (d === "uniform") {
          if (size && +size > 64) throw new Unsupported("uniform array limit");
          if (!symbols.has(name)) symbols.set(name, size
            ? Array.from({ length: +size }, (_, i) => uniform(state, material, name, type, i))
            : uniform(state, material, name, type));
        } else if (d === "attribute" || (vertex && d === "in")) {
          if (!symbols.has(name)) symbols.set(name, T.attribute(name, type));
        } else if (d === "out" || (vertex && d === "varying")) outputs.push(name);
      }
      return "";
    });
    return [src, outputs];
  };
  const [vertex, varyings] = stage(shader.vertexShader, true);
  const [fragment, outputs] = stage(shader.fragmentShader, false);
  const vert = new Graph(T, new Map(symbols));
  vert.compile(vertex);
  for (const name of varyings) {
    if (vert.scope.has(name)) symbols.set(name, T.varying(vert.lookup(name)));
  }

  symbols.set("vUv", symbols.get("vUv") ?? T.uv());
  symbols.set("normal", T.normalViewGeometry);
  symbols.set("vViewPosition", T.positionView.negate());
  symbols.set("diffuseColor", T.vec4(T.materialColor));
  symbols.set("totalEmissiveRadiance", T.materialEmissive);
  // The reviewed coating loop selects only scalar/vector values. Keep lazy
  // branches for arbitrary programs, especially early returns or texture loads
  // guarded by a bounds check. The stock benchmark retains r187's lowering.
  const compact = state.compactChoices && material.isMeshPhysicalMaterial &&
    /\bfor\s*\(/.test(fragment) && /\btexture(?:2D)?\s*\(/.test(fragment);
  const frag = new Graph(T, new Map(symbols), compact);
  frag.compile(fragment);
  if (material.isShaderMaterial) {
    let clip = vert.lookup("gl_Position");
    // Cameras use native [0,1] clip depth. Only raw GL clip vertices need remapping.
    if (!/\bprojectionMatrix\b/.test(vertex)) clip = T.vec4(clip.xy, clip.z.add(clip.w).mul(0.5), clip.w);
    if (sprites) {
      const offset = T.uv().mul(2).sub(1).mul(vert.lookup("gl_PointSize")).div(T.screenSize).mul(clip.w);
      clip = T.vec4(clip.xy.add(offset), clip.zw);
    }
    node.vertexNode = clip;
    const color = frag.lookup(outputs[0] ?? "gl_FragColor");
    node.fragmentNode = frag.discarded
      ? T.Fn(() => { T.Discard(frag.discarded); return color; })()
      : color;
  } else {
    const position = vert.lookup("transformed");
    if (position !== T.positionLocal) node.positionNode = position;
    for (const [symbol, output] of [["diffuseColor", "colorNode"], ["totalEmissiveRadiance", "emissiveNode"], ["normal", "normalNode"]]) {
      if (frag.lookup(symbol) !== symbols.get(symbol)) node[output] = frag.lookup(symbol);
    }
    if (frag.discarded) node.maskNode = T.not(frag.discarded);
  }
}

function basicNode(THREE: any, material: any) {
  const node = new THREE.NodeMaterial();
  for (const prop of ["transparent", "opacity", "side", "depthWrite", "depthTest", "blending", "toneMapped", "fog", "premultipliedAlpha"]) {
    if (material[prop] !== undefined) node[prop] = material[prop];
  }
  return node;
}

function fallback(state: State, material: any) {
  const node = basicNode(state.THREE, material);
  const T = state.T;
  const entries = Object.entries<any>(material.uniforms ?? {});
  const input = entries.find(([, u]) => u?.value?.isTexture && !u.value.isCubeTexture && !u.value.isData3DTexture && !u.value.isDataArrayTexture);
  if (input) {
    const tex = uniform(state, material, input[0], "sampler2D");
    node.fragmentNode = tex.sample(tex.value.isRenderTargetTexture ? T.uv().flipY() : T.uv());
  } else {
    const tint = entries.find(([, u]) => u?.value?.isColor);
    const rgb = tint ? uniform(state, material, tint[0], "vec3") : T.vec3(1);
    node.fragmentNode = T.vec4(rgb, T.materialOpacity);
  }
  return node;
}

// WebGPU has 1-pixel points. Reuse point buffers as per-instance attributes on a
// quad, leaving the application's scene graph and original draw ranges intact.
function installPointSprites(state: State) {
  const { renderer, THREE, stats } = state;
  const sprites = new WeakSet<object>();
  if (!renderer.renderObject) return sprites;
  // r187 compileAsync bypasses setRenderObjectFunction. Intercept the shared draw
  // method so precompilation sees the same instance layout as render().
  const previous = renderer.renderObject;
  const meshes = new WeakMap<any, any>();
  renderer.renderObject = function (
    object: any, scene: any, camera: any, geometry: any, material: any, group: any, lights: any, clipping: any, pass: any,
  ) {
    if (material.isShaderMaterial && object.isInstancedMesh) {
      state.variants.set(material, object.instanceColor
        ? "#define USE_INSTANCING 1\n#define USE_INSTANCING_COLOR 1\n"
        : "#define USE_INSTANCING 1\n");
    }
    if (object.isPoints && material.isShaderMaterial && /\bgl_PointSize\b/.test(material.vertexShader) && !geometry.index) {
      let cached = meshes.get(geometry);
      const start = geometry.drawRange.start;
      if (!cached || cached.start !== start) {
        if (cached) cached.mesh.geometry.dispose();
        const quad = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1));
        const buffers = [];
        for (const [name, source] of Object.entries<any>(geometry.attributes)) {
          if (!source.isBufferAttribute) continue;
          const data = start ? source.array.subarray(start * source.itemSize) : source.array;
          const instance = new THREE.InstancedBufferAttribute(data, source.itemSize, source.normalized);
          instance.setUsage(source.usage);
          quad.setAttribute(name === "position" ? "trtPosition" : name, instance);
          buffers.push({ source, instance });
        }
        if (!cached) {
          geometry.addEventListener("dispose", () => {
            meshes.get(geometry)?.mesh.geometry.dispose();
            meshes.delete(geometry);
          });
        }
        cached = { start, mesh: new THREE.Mesh(quad, material), buffers };
        meshes.set(geometry, cached);
        stats.sprites++;
      }
      sprites.add(material);
      const { mesh, buffers } = cached;
      mesh.geometry.instanceCount = Math.max(0, Math.min(geometry.drawRange.count, geometry.attributes.position.count - start));
      for (const pair of buffers) pair.instance.version = pair.source.version;
      mesh.matrixWorld.copy(object.matrixWorld);
      mesh.material = material;
      mesh.receiveShadow = object.receiveShadow;
      mesh.layers.mask = object.layers.mask;
      mesh.onBeforeRender = object.onBeforeRender;
      mesh.onAfterRender = object.onAfterRender;
      object = mesh;
      geometry = mesh.geometry;
    }
    previous.call(renderer, object, scene, camera, geometry, material, group, lights, clipping, pass);
  };
  return sprites;
}

/** Safe to call at the start of every render, including nested render-target passes. */
export function prepareMaterials(renderer: any, _scene: any): void {
  if (!renderer?.library?.fromMaterial || installed.has(renderer)) return;
  const { THREE, TSL: T } = globalThis as any;
  if (!THREE?.NodeMaterial || !T?.Fn) return;
  const stats: Stats = { shaders: 0, patches: 0, sprites: 0, fallbacks: 0, reasons: [] };
  const boot = (globalThis as any).__boot;
  const catalog = !!boot?.game?.revision;
  const compactChoices = catalog && boot.game.trial === "candy" && boot.tune !== "stock";
  const state = { renderer, THREE, T, stats, catalog, compactChoices, patches: new WeakMap(), variants: new WeakMap() };
  installed.set(renderer, state);
  const sprites = installPointSprites(state);
  const library = renderer.library;
  const stock = library.fromMaterial;
  library.fromMaterial = function (material: any) {
    if (material.isNodeMaterial) return material;
    const custom = material.isShaderMaterial;
    const node = custom ? basicNode(THREE, material) : stock.call(this, material);
    if (!node || (!custom && !Object.hasOwn(material, "onBeforeCompile"))) return node;
    try {
      compile(state, material, node, program(state, material), sprites.has(material));
      if (custom) stats.shaders++;
      else stats.patches++;
      return node;
    } catch (error) {
      const reason = error instanceof Unsupported ? error.message : "invalid shader";
      if (stats.reasons.length < 8 && !stats.reasons.includes(reason)) stats.reasons.push(reason);
      if (state.catalog) {
        // A published scene must never silently substitute a different shader.
        const name = String(material.type || (custom ? "ShaderMaterial" : "material"));
        throw new Error("ThreeRT cannot translate " + name + " in this revision: " + reason);
      }
      stats.fallbacks++;
      return custom ? fallback(state, material) : stock.call(this, material);
    }
  };
}
