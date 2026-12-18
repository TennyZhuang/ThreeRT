// Run directly with --window-bench --script. Isolate swapchain pacing from
// Three, ray queries, asset loading and shader compilation.
async function main() {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const context = __threertGpuCanvas.getContext("webgpu");
  context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: "opaque" });
  let frame = 0;
  function draw() {
    const encoder = device.createCommandEncoder();
    const view = context.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [(frame++ % 4) * 0.1, 0.15, 0.1, 1] }],
    });
    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}
main().catch(error => {
  console.error(String(error), error.stack);
  __native.sys.exit(1);
});
