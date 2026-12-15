// Preserve a parallel dry mix on hosts without a convolution kernel. An
// unprocessed copy on the wet bus would double the direct signal. Never
// override an implementation supplied by the host or the browser.
export function installConvolverFallback(context = globalThis.AudioContext) {
  const proto = context?.prototype;
  if (!proto || typeof proto.createConvolver === 'function' || typeof proto.createGain !== 'function') return;
  let reported = false;
  Object.defineProperty(proto, 'createConvolver', {
    configurable: true, writable: true,
    value(this: BaseAudioContext) {
      if (!reported) {
        reported = true;
        console.warn('ThreeRT: convolution unavailable, wet audio muted');
      }
      const node = this.createGain();
      node.gain.value = 0;
      return Object.assign(node, { buffer: null, normalize: true });
    }
  });
}
