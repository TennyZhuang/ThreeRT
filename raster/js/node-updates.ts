// r187 NodeManager.updateForRender dispatches the same heterogeneous TSL
// program for every mesh. Give the common operations separate call sites so
// JSC can specialize them. Never cache a material, transform or uniform value.
const installed = new WeakSet<object>();
const GENERIC = 0, RENDER = 1, FRAME = 2, OBJECT = 3, MATERIAL = 4;

function attach(manager: any, base: any) {
  const frame = manager?.nodeFrame;
  if (!frame || !(frame.updateMap instanceof WeakMap) ||
      typeof manager.getNodeFrameForRender !== 'function' ||
      typeof manager.updateForRender !== 'function' || typeof frame.updateNode !== 'function' ||
      Object.hasOwn(manager, 'updateForRender') || Object.hasOwn(frame, 'updateNode') ||
      Object.hasOwn(frame, '_getMaps') ||
      !Object.isExtensible(manager)) return;

  const original = manager.updateForRender, updateNode = frame.updateNode;
  const getType = base.getUpdateType, self = base.updateReference;
  const plans = new WeakMap<any[], number[] | null>();

  // The list belongs to NodeBuilderState and can be shared by many objects.
  // Record only hints. Check live methods and types at each use, including
  // after a callback changes another node or replaces an entry in the list.
  function plan(list: any[]) {
    const ops: number[] = [];
    let useful = 0;
    for (const node of list) {
      let op = GENERIC;
      // Inspect data fields without invoking getters ahead of their turn.
      if (node && !Object.hasOwn(node, 'getUpdateType') && !Object.hasOwn(node, 'updateReference')) {
        const type = Object.getOwnPropertyDescriptor(node, 'updateType')?.value;
        if (type === 'object') {
          op = Object.getOwnPropertyDescriptor(node, 'isMaterialReferenceNode')?.value ? MATERIAL : OBJECT;
        } else {
          if (type === 'render') op = RENDER;
          if (type === 'frame') op = FRAME;
        }
      }
      ops.push(op);
      if (op !== GENERIC) useful++;
    }
    const result = useful >= 4 && useful * 2 >= list.length ? ops : null;
    plans.set(list, result);
    return result;
  }

  manager.updateForRender = function (object: any) {
    if (this !== manager || this.nodeFrame !== frame || frame.updateNode !== updateNode)
      return original.call(this, object);
    const current = this.getNodeFrameForRender(object);
    const list = object.getNodeBuilderState().updateNodes;
    if (current !== frame || !Array.isArray(list) || list.length < 4) {
      for (const node of list) current.updateNode(node);
      return;
    }
    let ops = plans.get(list);
    if (ops === undefined) ops = plan(list);
    if (!ops) {
      for (const node of list) frame.updateNode(node);
      return;
    }

    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      if (frame.updateNode !== updateNode) {
        frame.updateNode(node);
        continue;
      }
      switch (ops[i]) {
        case MATERIAL:
          if (node.getUpdateType === getType && node.updateType === 'object') {
            // Both callbacks still run. Textures, arrays, nested properties
            // and explicit material references retain their original behavior.
            node.updateReference(frame);
            node.update(frame);
            continue;
          }
          break;
        case OBJECT:
          if (node.getUpdateType === getType && node.updateType === 'object' &&
              node.updateReference === self) {
            node.update(frame);
            continue;
          }
          break;
        // Read NodeFrame's actual stamps. Nested render passes may restore an
        // earlier renderId and callbacks returning false must be tried again.
        case RENDER:
          if (node.getUpdateType === getType && node.updateType === 'render' &&
              node.updateReference === self && frame.updateMap.get(node)?.renderId === frame.renderId)
            continue;
          break;
        case FRAME:
          if (node.getUpdateType === getType && node.updateType === 'frame' &&
              node.updateReference === self && frame.updateMap.get(node)?.frameId === frame.frameId)
            continue;
          break;
      }
      frame.updateNode(node);
    }
  };
}

export function installNodeUpdates(renderer: any, boot: any) {
  if (boot?.tune === 'stock' || boot?.tune === 'bridge' ||
      !renderer?.backend?.isWebGPUBackend || !renderer.contextNode?.isContextNode ||
      installed.has(renderer)) return;
  // Publishers can bundle their own copy of Three. Take method identities
  // from this renderer's ContextNode -> Node chain, never another JS module.
  const context = Object.getPrototypeOf(renderer.contextNode);
  const base = context && Object.getPrototypeOf(context);
  if (context?.constructor?.type !== 'ContextNode' || base?.constructor?.type !== 'Node' ||
      typeof base.getUpdateType !== 'function' || typeof base.updateReference !== 'function') return;
  installed.add(renderer);
  if (renderer._nodes) return attach(renderer._nodes, base);

  // The renderer creates NodeManager during async init. Leave init(), its
  // promise and any wrappers around _renderObjects untouched.
  const draw = renderer._renderObjects;
  if (typeof draw !== 'function' || !Object.isExtensible(renderer)) return;
  let pending = true;
  renderer._renderObjects = function first(...args: any[]) {
    if (pending && this._nodes) {
      pending = false;
      attach(this._nodes, base);
      if (this._renderObjects === first) this._renderObjects = draw;
    }
    return draw.apply(this, args);
  };
}
