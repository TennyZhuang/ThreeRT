// Three r187 builds a CPU-owned NodeUniformsGroup for generated uniforms.
// A transformed object often changes two matrices separated by just 16 bytes.
// Submitting the original intervening bytes saves a JS call and a Vulkan copy.
const uniformCopyDst = 0x40 | 0x08;
const installed = new WeakSet<object>();

export function installUniformUploads(renderer: any, boot: any) {
  const backend = renderer?.backend;
  if (boot?.tune === 'stock' || !backend?.isWebGPUBackend ||
      typeof backend.updateBinding !== 'function' || installed.has(backend)) return;
  installed.add(backend);
  const update = backend.updateBinding;
  backend.updateBinding = function (group: any) {
    // Never combine arbitrary queue writes, user-supplied NodeUniformBuffer
    // updates or storage. Their gaps may contain data written on the GPU.
    if (group?.isNodeUniformsGroup && group.isUniformsGroup && group.isUniformBuffer &&
        !group.isNodeUniformBuffer && !group.isStorageBuffer) {
      const ranges = group.updateRanges;
      if (Array.isArray(ranges) && ranges.length >= 2) {
        const data = group.buffer;
        if (data instanceof Float32Array && data.byteLength <= 4096) {
          const first = ranges[0].start;
          let end = first;
          for (const {start, count} of ranges) {
            if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count <= 0 ||
                start < end || start - end > 32 || start + count > data.length) {
              return update.call(this, group);
            }
            end = start + count;
          }
          const target = this.get(group)?.buffer;
          if (target?.usage === uniformCopyDst && target.mapState === 'unmapped' &&
              !target._destroyed && target.size >= data.byteLength) {
            // writeBuffer takes a byte destination but source units are floats.
            return this.device.queue.writeBuffer(target, first * 4, data, first, end - first);
          }
        }
      }
    }
    return update.call(this, group);
  };
}
