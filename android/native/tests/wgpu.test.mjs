import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const cwd = dirname(import.meta.dirname);
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n','\n');

test('Android shares the locked desktop wgpu sources and preserves deferred loss handling', () => {
  const data = execFileSync('cargo', ['metadata','--locked','--offline',
    '--format-version','1','--filter-platform','aarch64-linux-android'],
    { cwd, encoding:'utf8', maxBuffer:32*1024*1024 });
  const { packages } = JSON.parse(data);
  const shared = resolve(cwd, '../../renderer/third_party');
  for (const name of ['wgpu','wgpu-core','wgpu-hal']) {
    const pkgs = packages.filter(p => p.name === name);
    assert.equal(pkgs.length, 1);
    assert.match(pkgs[0].version, /^31\./);
    assert.equal(realpathSync(dirname(pkgs[0].manifest_path)),realpathSync(join(shared,name)));
  }
  const src = join(shared,'wgpu-core/src');
  const device = read(join(src,'device/resource.rs'));
  const lose = device.slice(device.indexOf('fn lose(&self'), device.indexOf('fn release_gpu_resources('));
  assert.match(lose,/valid.swap\(false/);
  assert.doesNotMatch(lose,/self\.release_gpu_resources/);
  assert.match(device,/drop\(snatch_guard\);[\s\S]*?if should_release_gpu_resource \{\s*self.release_gpu_resources\(\);/);
  const present = read(join(src,'present.rs'));
  assert.match(present,/drop\(present.acquired_texture.take\(\)\);\s*return Ok\(Status::Lost\)/);
  assert.match(present,/drop\(present.acquired_texture.take\(\)\);\s*return Ok\(\(\)\)/);
  assert.match(present,/let error = device.handle_hal_error\(err\);\s*if cfg!\(target_os = "android"\) && !device.is_valid\(\) \{\s*Ok\(Status::Lost\)\s*\} else \{\s*Err\(SurfaceError::from\(error\)\)/);
  assert.match(present,/present.device.check_is_valid\(\)\?/);
});
