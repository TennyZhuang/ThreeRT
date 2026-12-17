// Compare the actual 8-bit PNG outputs before encoding the images or videos.
// HQ is only a higher-sample reference. This does not test temporal stability.
export function difference(a: Buffer, b: Buffer) {
  if (a.length !== b.length) throw new Error("Mismatched captures");
  let sum = 0, changed = 0;
  for (let i = 0; i < a.length; i += 3) {
    const r = Math.abs(a[i] - b[i]), g = Math.abs(a[i + 1] - b[i + 1]), blue = Math.abs(a[i + 2] - b[i + 2]);
    sum += r + g + blue;
    if (Math.max(r, g, blue) > 16) changed++;
  }
  return { mae: sum / a.length, over16: 300 * changed / a.length };
}
