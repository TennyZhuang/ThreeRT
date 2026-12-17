// Compare a hosted release snapshot with the project that owns the ladder.
// No machine paths, ID mappings or generated overrides are kept by the host.
import {deepStrictEqual} from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {normalizeQuality, validateManifestSchema, type ThreeRTManifest} from '../catalog/manifest.ts';
import {readSources} from '../catalog/sources.ts';

export function checkQuality(author: unknown, catalog: ThreeRTManifest[]) {
  const errors = validateManifestSchema(author);
  if (errors.length) throw Error(errors.join('\n'));
  const project = author as ThreeRTManifest;
  const entries = catalog.filter(m => m.id === project.id);
  if (entries.length !== 1) throw Error(`Expected one catalog entry for ${project.id}, found ${entries.length}`);
  // IDs and quality settings follow the source project. The catalog owns
  // release metadata, pinned URLs and the byte digest of the published entry.
  try {
    deepStrictEqual(normalizeQuality(entries[0]), normalizeQuality(project));
  } catch (error) {
    throw Error(`${project.id} quality differs from project\n${(error as Error).message}`);
  }
  return project.id;
}

if (import.meta.main) {
  const projects = process.argv.slice(2);
  if (!projects.length) throw Error('Usage: node android/tools/check-quality.ts GAME_DIR [GAME_DIR ...]');
  const {manifests} = readSources();
  for (const dir of projects) {
    const manifest = JSON.parse(readFileSync(join(dir, 'threert.json'), 'utf8'));
    console.log(checkQuality(manifest, manifests), 'quality matches');
  }
}
