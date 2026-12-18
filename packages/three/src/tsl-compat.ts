// Runtime contracts for the parts of Three's WGSL node builder missing from
// its declarations. Keep the renderer stub and the prototype dispatch here.
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { failureDetail } from "./three-compat.ts";

// TSL creates proxy nodes with custom properties, swizzles and application-
// defined methods. Only nodes themselves need unrestricted dynamic access.
export type Node = any;
export const T = TSL as unknown as Record<string, Node>;

// In r187 TextureNode schedules its UV matrix update per object, but the
// callback reads only the base texture. Match the actual owned uniform,
// never a matrix value, a callback's source text or a synthetic probe.
export function textureMatrixUniform(owner: Node, textures: Iterable<Node>) {
  for (const base of textures) {
    if (base.constructor === THREE.TextureNode && base.updateType === "none" && base._matrixUniform === owner) return true;
  }
  return false;
}

export type Override = (builder: Pick<BuilderContract, "shaderStage">) => Node;
export interface BuildContext {
  overrideNodes?: Map<Node, Override | null>;
}
export interface Flow {
  code: string;
  result: string;
  vars?: string;
}
export interface Uniform {
  type: string;
  node: Node;
  source?: Node;
  index?: number;
}
export type SampledTexture = THREE.Texture & {
  isCubeTexture?: boolean;
  is3DTexture?: boolean;
  isData3DTexture?: boolean;
  isDepthTexture?: boolean;
  isArrayTexture?: boolean;
  isVideoTexture?: boolean;
  isStorageTexture?: boolean;
  isFramebufferTexture?: boolean;
  renderTarget?: THREE.RenderTarget | null;
};

interface BuilderContract extends THREE.NodeBuilder {
  material: THREE.Material & { positionNode?: THREE.Node | null };
  scene: THREE.Scene | null;
  shaderStage: string;
  globalCache: THREE.NodeCache;
  currentFunctionNode: THREE.Node | null;
  codes: { fragment: { code: string }[] };
  context: BuildContext;
  setContext(context: BuildContext): void;
  setShaderStage(stage: string): void;
  getDataFromNode(node: Node, stage: string, cache: THREE.NodeCache | null): unknown;
  getVarFromNode(node: Node): unknown;
  hasWriteUsage(node: Node): boolean;
  addNode(node: Node): void;
  getCodes(stage: string): string;
  generateConst(type: string): string;
  flowStagesNode(node: Node, type: string): Flow;
  getMethod(method: string, output: string): string;
  getDeclarationName(node: Node): string;
  getPropertyName(node: Node, stage: string): string;
  getUniformFromNode(node: Node, type: string, stage: string, name: string | null): Uniform;
  _getLayoutInputs(shader: Node, inputs: Node): unknown;
}

const WGSLBuilder = (
  THREE as unknown as {
    WGSLNodeBuilder: new (object: THREE.Object3D, renderer: ReturnType<typeof builderRenderer>) => BuilderContract;
  }
).WGSLNodeBuilder;
const NodeBuilder: Pick<BuilderContract, "getUniformFromNode"> = Object.getPrototypeOf(WGSLBuilder.prototype);
export const OverrideContext = (
  THREE as unknown as {
    OverrideContextNode: new (overrides: Map<Node, Override>, flowNode: Node, shaderStage: string) => Node;
  }
).OverrideContextNode;

export class Builder extends WGSLBuilder {
  // Use NodeBuilder's uniform allocation. The WebGPU subclass also creates
  // bind groups, which are owned by ThreeRT for material functions.
  override getUniformFromNode(node: Node, type: string, stage: string, name: string | null = null) {
    return NodeBuilder.getUniformFromNode.call(this, node, type, stage, name);
  }

  // Three r187 normally emits a separate WGSL function for setLayout().
  // A retry may request inlining when a helper reads hit-local state.
  inlineLayouts = false;
  protected layouts = false;
  override _getLayoutInputs(shader: Node, inputs: Node) {
    this.layouts = true;
    return this.inlineLayouts ? null : super._getLayoutInputs(shader, inputs);
  }
}

/** What the builder asks of a renderer while it builds a slot (nothing is drawn). */
class RasterInput extends Error {}

export function buildFailure(err: unknown) {
  if (err instanceof RasterInput) return err.message;
  const message = failureDetail(err, 100);
  return `something three.js could not build outside a rasterizer (${message})`;
}

export const builderRenderer = (hybrid: boolean) => ({
  ...(hybrid && { coordinateSystem: THREE.WebGPUCoordinateSystem }),
  backend: {
    utils: { getTextureSampleData: () => ({ primarySamples: 1 }) },
    capabilities: { getUniformBufferLimit: () => 65536 },
    compatibilityMode: false,
  },
  debug: { diagnostics: { keywords: false } },
  hasFeature: () => false,
  hasCompatibility: () => false,
  getRenderTarget: () => null,
  getCanvasTarget() {
    throw new RasterInput("the current viewport texture (screen space)");
  },
  getDrawingBufferSize() {
    throw new RasterInput("an active camera pass or drawing buffer (screen space)");
  },
  getMRT: () => null,
  contextNode: null,
  library: null,
});
