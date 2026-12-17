// One development-only script for both hosts. Constructor hooks never
// forward the launch intent, catalog record or device model to the policy.
import { optimize, type Optimizer } from '../optimizer/index.ts';
const sessions = new WeakMap<object, Optimizer>();
(globalThis as any).__portable = {
  renderer(value: any) {
    const optimizer = optimize(value);
    if (optimizer) sessions.set(value, optimizer);
    return !!optimizer;
  },
  stats(value: any) {
    return sessions.get(value)?.stats();
  },
  graph(node: any) {
    if (node?.isRenderPipeline) sessions.get(node.renderer)?.pipeline(node);
  },
};
