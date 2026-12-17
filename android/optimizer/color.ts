import { functionGraph, type NoiseLibrary } from '../runtime/materialx.ts';
declare const __THREERT_NOISE_LIBRARY__: NoiseLibrary;
// Move arithmetic base paint on dense opaque surfaces to a varying.
// The original position path, texture level, lighting and opacity survive.
// Refuse implicit texture derivatives, screen and render target feedback.
const pure = new Set([
  'MathNode',
  'OperatorNode',
  'SplitNode',
  'JoinNode',
  'ConvertNode',
  'ConstNode',
  'UniformNode',
  'UniformGroupNode',
  'ArrayElementNode',
  'UniformArrayNode',
  'AttributeNode',
  'VaryingNode',
  'SubBuild',
  'VarNode',
  'FunctionOverloadingNode',
  'TextureNode',
  'SetNode',
  'FlipNode',
]);
export function arithmetic(root: any, minimum: number, builder: any) {
  const stack = [root],
    seen = new Set();
  let special = 0;
  const verified = new Set();
  while (stack.length) {
    const n = stack.pop();
    if (!n?.isNode || seen.has(n)) continue;
    if (seen.size >= 1600 || !pure.has(n.type)) return false;
    if (
      n.isAssignNode ||
      n.isAtomicNode ||
      n.isStorageBufferNode ||
      n.isComputeNode ||
      n.isDiscardNode ||
      n.isReferenceNode ||
      n.isScreenNode ||
      n.isViewportTextureNode ||
      ['dFdx', 'dFdy', 'fwidth'].includes(n.method)
    )
      return false;
    if (
      n.isTextureNode &&
      (!n.levelNode ||
        !n.uvNode ||
        n.gradNode ||
        n.compareNode ||
        n.depthNode ||
        n.biasNode ||
        n.offsetNode ||
        n.value?.isRenderTargetTexture ||
        n.value?.isDepthTexture ||
        n.value?.isVideoTexture)
    )
      return false;
    if (n.isTextureNode) {
      // referenceNode holds the texture binding, not a second sample.
      // Only the active coordinates and explicit mip level are evaluated.
      stack.push(n.uvNode, n.levelNode);
    } else if (n.type === 'FunctionOverloadingNode') {
      // Only arithmetic overloads. A guest closure with arbitrary subnodes
      // cannot safely be moved to a different shader stage.
      if (
        !Array.isArray(n.parametersNodes) ||
        typeof n.getCandidateFn !== 'function' ||
        typeof __THREERT_NOISE_LIBRARY__ === 'undefined'
      )
        return false;
      if (typeof builder?.buildFunctionNode !== 'function') return false;
      const shader = n.getCandidateFn(builder)?.shaderNode;
      if (!shader || shader.layout?.type !== 'float' || shader.layout?.inputs?.[0]?.type !== 'vec3')
        return false;
      if (!verified.has(shader)) {
        const plain = builder.buildFunctionNode(shader);
        const key = functionGraph(plain),
          noise = __THREERT_NOISE_LIBRARY__;
        if (!key || (key !== noise.perlin && key !== noise.worley)) return false;
        verified.add(shader);
      }
      for (const u of n.parametersNodes) stack.push(u);
      special++;
    } else {
      if (n.isSubBuildNode && n.name !== 'VERTEX') return false;
      if (!n.getChildren) return false;
      for (const c of n.getChildren()) stack.push(c);
    }
    seen.add(n);
  }
  return special > 0 && seen.size >= minimum;
}

// Keep a fine periodic blend in the fragment shader. Along a path of
// affine operations, the two endpoints of the selected blend are enough
// to reconstruct the whole expression for that occurrence. Leave shared
// subtrees intact and clone just this path, never the publisher graph.
function detailCost(root: any, profile?: number[][]) {
  const seen = new Set(),
    stack = [root];
  let periodic = 0,
    edges = 0,
    noise = 0;
  while (stack.length) {
    const n = stack.pop();
    if (!n?.isNode || seen.has(n)) continue;
    if (seen.size >= 120 || n.isTextureNode || !n.getChildren) return Infinity;
    seen.add(n);
    if (n.type === 'FunctionOverloadingNode') noise++;
    if (n.method === 'fract' || n.method === 'mod') periodic++;
    if (n.method === 'step' || n.method === 'smoothstep') edges++;
    for (const c of n.getChildren()) stack.push(c);
  }
  if (!periodic || !edges || noise > 2) return Infinity;
  const cost = seen.size + noise * 8;
  // Several periodic dimensions can alias simultaneously. Prefer retaining
  // these in the fragment stage even over a cheaper one-dimensional wave.
  const weight = cost / (periodic * periodic * Math.min(2, edges));
  profile?.push([periodic, edges, noise, seen.size, Math.round(weight * 100)]);
  return weight;
}
export function splitBlend(root: any, profile?: number[][]) {
  type Pair = { a: any; b: any; factor: any; cost: number };
  function visit(n: any, depth: number): Pair | null {
    if (!n || depth > 32 || ++work > 256) return null;
    const mix = n.type === 'MathNode' && n.method === 'mix';
    if (!mix && !(n.type === 'OperatorNode' && ['+', '-', '*', '/'].includes(n.op))) return null;
    let best: Pair | null = null;
    if (mix) {
      const cost = detailCost(n.cNode, profile);
      if (cost < Infinity && n.cNode?.mix) best = { a: n.aNode, b: n.bNode, factor: n.cNode, cost };
    }
    for (const key of n.op === '/' ? ['aNode'] : ['aNode', 'bNode']) {
      const next = visit(n[key], depth + 1);
      if (!next || (best && best.cost <= next.cost)) continue;
      const copy = (v: any) => {
        const a = key === 'aNode' ? v : n.aNode,
          b = key === 'bNode' ? v : n.bNode;
        return mix ? new n.constructor(n.method, a, b, n.cNode) : new n.constructor(n.op, a, b);
      };
      best = { ...next, a: copy(next.a), b: copy(next.b) };
    }
    return best;
  }
  let work = 0;
  const pick = visit(root, 0);
  if (!pick?.a?.toVarying || !pick.b?.toVarying) return null;
  return pick.factor.mix(pick.a.toVarying(), pick.b.toVarying());
}

// Cost and interpolation thresholds for the whole class of dense meshes.
// Sparse meshes cannot represent high-frequency color at vertex resolution.
const minimumVertices = 8000;
const minimumPaintNodes = 140;
export function vertexPaint(local: any, object: any, builder: any, hybrid = false, profile?: number[][]) {
  const g = object?.geometry,
    c = local.colorNode;
  if (
    !c?.toVarying ||
    !object?.isMesh ||
    object.isSkinnedMesh ||
    object.isInstancedMesh ||
    object.isBatchedMesh ||
    object.morphTargetInfluences?.length ||
    !g ||
    g.groups?.length ||
    !(g.attributes?.position?.count >= minimumVertices) ||
    !g.attributes?.normal ||
    !local.isMeshLambertNodeMaterial ||
    local.vertexNode ||
    local.fragmentNode ||
    local.normalNode ||
    local.transparent ||
    local.alphaTest ||
    local.alphaHash ||
    local.alphaTestNode ||
    local.maskNode ||
    local.map ||
    local.depthNode ||
    local.outputNode ||
    local.opacityNode ||
    !local.depthTest ||
    !local.depthWrite ||
    !arithmetic(c, minimumPaintNodes, builder)
  )
    return false;
  const split = hybrid && splitBlend(c, profile);
  local.colorNode = split || c.toVarying();
  return split ? 'split' : 'whole';
}
