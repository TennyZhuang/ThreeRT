import { build } from 'esbuild';
import { resolve } from 'node:path';
import { referenceNoise } from './materialx.ts';

export async function buildOptimizer(outfile: string) {
  await build({
    entryPoints: [resolve(import.meta.dirname, '../optimizer/index.ts')],
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    bundle: true,
    minify: true,
    outfile,
    define: { __ANDROID_HOST__: 'false', __THREERT_NOISE_LIBRARY__: JSON.stringify(referenceNoise()) },
  });
}
if (import.meta.main) {
  const output = resolve(import.meta.dirname, '../../out/android/optimizer.mjs');
  await buildOptimizer(output);
  console.log(output);
}
