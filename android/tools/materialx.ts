// Generate the references directly from the pinned upstream implementations
// at APK build time. Publisher code never contributes shader signatures.
import { WGSLNodeBuilder } from 'three/webgpu';
import { mx_noise_float, mx_worley_noise_float, vec3 } from 'three/tsl';
import { functionGraph, type NoiseLibrary } from '../runtime/materialx.ts';

export function referenceNoise(): NoiseLibrary {
  const builder: any = new WGSLNodeBuilder(null as any, {
    backend: {}, debug: {diagnostics: {keywords: true}}, hasFeature: () => false,
  } as any);
  builder.setShaderStage('fragment');
  const noise: any = mx_noise_float(vec3(0));
  const cellular: any = mx_worley_noise_float(vec3(0));
  const overload = noise.aNode.aNode.functionNodes.find((f: any) => f.shaderNode.layout.inputs[0].type === 'vec3');
  const perlin = functionGraph(builder.buildFunctionNode(overload.shaderNode));
  const worley = functionGraph(builder.buildFunctionNode(cellular.shaderNode));
  if (!perlin || !worley || perlin === worley) throw Error('Review upstream MaterialX noise definitions');
  return { perlin, worley };
}
