// Node substitutions and synthetic Three nodes for a material flow.
import * as THREE from "three/webgpu";
import { surfaceDifferential } from "./hybrid-footprint.ts";
import { T, type Node, type Override } from "./tsl-compat.ts";
import { fromFloats } from "./tsl-inputs.ts";

// Build the index with Three so loops, instanceIndex and computed indices all
// use the same type conversions and scopes as ordinary TSL array accesses.
export class UniformRead extends THREE.Node {
  readonly indexNode: Node;
  private readonly slot: number;
  private readonly length: number;
  private readonly vertex: boolean;
  private readonly scalar?: string;
  constructor(index: Node, slot: number, length: number, vertex: boolean, scalar?: string) {
    super(scalar ?? "vec4");
    this.indexNode = index;
    this.scalar = scalar;
    this.slot = slot;
    this.length = length;
    this.vertex = vertex;
  }
  override generate(builder: THREE.NodeBuilder) {
    const i = `${this.slot}u + min(${this.indexNode.build(builder, "uint")}, ${this.length - 1}u)`;
    const row = this.vertex ? `motion.params[${i}]` : `rtArrayElement(m, ${i})`;
    return this.scalar ? fromFloats(this.scalar, row + ".xy") : row;
  }
}

/** Whether a node is that of a buffer attribute (`bufferAttribute`, `instancedBufferAttribute` and their kin). */
const isAttributeBuffer = (n: Node): boolean =>
  typeof n.getInputType === "function" && n.isBufferNode === true && n.getInputType() === "bufferAttribute";

/**
 * three.js's overrides by node, and the nodes of buffer attributes as they are met: such a node is made where it is
 * used, often inside a function that is called while the slot is built, so no list made before can name it.
 */
// Recognize the depth *difference* used by Three's softParticles(). Keep
// the original TSL contrast curve, mixing, distance and opacity graph.
// A standalone depth texture or a different screen UV is not this input.
let depthClass: object | undefined;

function sceneDepthGap(node: Node) {
  if (node.op !== "-" || node.aNode?.node !== T.positionView || node.aNode.components !== "z") return false;
  const rhs = node.bNode?.isVarNode ? node.bNode.node : node.bNode;
  if (!rhs?.shaderNode || rhs.shaderNode !== T.perspectiveDepthToViewZ?.shaderNode) return false;
  const [sample, near, far] = rhs.rawInputs ?? [];
  return (
    near === T.cameraNear &&
    far === T.cameraFar &&
    sample?.uvNode === T.screenUV &&
    sample.constructor === (depthClass ??= T.viewportDepthTexture().constructor)
  );
}

export class StorageRead extends THREE.Node {
  readonly indexNode: Node;
  private readonly binding: () => number;
  private readonly width: number;
  private readonly element: string;
  constructor(index: Node, binding: () => number, width: number, element: string) {
    super(element);
    this.indexNode = index;
    this.binding = binding;
    this.width = width;
    this.element = element;
  }
  override generate(builder: THREE.NodeBuilder) {
    // Setup and analysis also visit inputs an optimized graph never
    // emits. Allocate only when generating an actual read.
    const binding = this.binding();
    const index = this.indexNode.build(builder, "uint");
    const words = `rtStorage(m,${binding}u,${index},${this.width}u).${"xyzw".slice(0, this.width)}`;
    const type = this.element.startsWith("u") ? "u32" : this.element.startsWith("i") ? "i32" : "f32";
    if (type === "u32") return words;
    return `bitcast<${this.width === 1 ? type : "vec" + this.width + "<" + type + ">"}>(${words})`;
  }
}

export class Overrides extends Map<Node, Override> {
  depth?: Override;
  footprint?: () => void;
  delta?: (name: string) => [Node, Node] | undefined;
  readonly differentialLocals = new Set<Node>();
  private readonly made = new Map<Node, Override>();
  private readonly attribute: (node: Node) => Node;
  constructor(list: [Node, () => Node][], attribute: (node: Node) => Node) {
    super();
    this.attribute = attribute;
    // (As three.js's `overrideNodes` does for a stage: what flows to the other stage is the node itself.)
    for (const [node, f] of list) this.set(node, builder => (builder.shaderStage === "fragment" ? f() : node));
  }
  override get(node: Node): Override | undefined {
    const known = super.get(node);
    if (this.depth && sceneDepthGap(node)) return this.depth;
    if (this.footprint && node.isMathNode && /^(fwidth|dFdx|dFdy)$/.test(node.method)) {
      if (known) return known;
      const value = surfaceDifferential(node, this.delta, this.differentialLocals);
      if (value) {
        this.footprint();
        const callback = () => value;
        this.set(node, callback);
        return callback;
      }
    }
    if (
      known !== undefined ||
      (!isAttributeBuffer(node) && !node.isStorageArrayElementNode && !node.isArrayBufferElementNode)
    )
      return known;
    let f = this.made.get(node);
    if (!f) {
      f = () => this.attribute(node);
      this.made.set(node, f);
    }
    return f;
  }
}

// Three merges nested override contexts into a plain Map. Preserve the
// lazy lookups for nodes created inside Fn(), including a storage lookup
// used as another lookup's index. Explicit inner entries (even null, which
// cancels the current override) always win.
export class NestedOverrides extends Map<Node, Override | null> {
  readonly root: Overrides;
  constructor(source: Map<Node, Override | null>, root: Overrides) {
    super(source);
    this.root = root;
  }
  override get(node: Node) {
    return this.has(node) ? super.get(node) : this.root.get(node);
  }
}

// Three converts colorNode to vec4 *before* multiplying opacity. A failed
// RGB expression therefore contributes alpha=1, but only if no later slot
// consumes a value written by it. Inspect the actual built graph, including
// nodes created inside Fn(), while the context and overrides are active.
export class ColorCheck extends THREE.Node {
  value: Node;
  rgb = false;
  safe = true;
  writing = true;
  footprint = false;
  line = -1;
  private writes = new Set<Node>();
  constructor(value: Node) {
    super("vec4");
    this.value = value;
  }
  override generate(builder: THREE.NodeBuilder) {
    const result = this.value.build(builder, "vec4");
    const type = this.value.getNodeType(builder);
    this.rgb = type === "vec3" || type === "color";
    return result;
  }
  visit(node: Node) {
    if (!this.writing) {
      if (this.writes.has(node) || node === T.diffuseColor) this.safe = false;
    } else if (node.isAssignNode) {
      const target = node.targetNode.getScope();
      if (!target.isVarNode) this.safe = false;
      else this.writes.add(target);
    }
  }
}

// Build all outputs of a lit surface in the same Three node flow. Shared
// expressions (including texture reads) then become a single local value.
// Let Three discover the node array as children for setup and analysis.
export class SurfaceOutputs extends THREE.Node {
  nodes: Node[];
  types: string[];
  values: string[] = [];
  constructor(source: Record<string, Node>, slots: ReadonlyArray<readonly [string, string, ...unknown[]]>) {
    super("float");
    this.nodes = slots.map(([slot]) => source[slot]);
    this.types = slots.map(([, type]) => type);
  }
  override generate(builder: THREE.NodeBuilder) {
    this.values = this.nodes.map((n, i) => n.build(builder, this.types[i]));
    return "0.0";
  }
}
