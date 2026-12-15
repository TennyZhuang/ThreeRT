import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {androidWgpuConfig} from '../wgpu.ts';

const cwd = dirname(import.meta.dirname);

function resolveWgpu(config = []) {
  const data = execFileSync('cargo',[...config,'metadata','--locked','--offline',
    '--format-version','1','--filter-platform','aarch64-linux-android'],
    {cwd,encoding:'utf8',maxBuffer:32*1024*1024});
  const pkg = JSON.parse(data).packages.find(p=>p.name==='wgpu-core');
  return dirname(pkg.manifest_path);
}

test('Android backport is local, locked, verified and keeps deferred cleanup', () => {
  const dir = mkdtempSync(join(tmpdir(),'ThreeRT wgpu '));
  try {
    const lock = readFileSync(join(cwd,'Cargo.lock'));
    const src = resolveWgpu();
    const file = 'src/device/resource.rs';
    const input = readFileSync(join(src,file),'utf8');
    const config = androidWgpuConfig(dir);
    assert.equal(androidWgpuConfig(dir),config);
    const local = resolveWgpu(['--config',config]);
    assert.notEqual(local,src);
    const output = readFileSync(join(local,file),'utf8');
    assert.match(input,/Eagerly release GPU resources/);
    assert.doesNotMatch(output,/Eagerly release GPU resources/);
    assert.match(output,/drop\(snatch_guard\);\s*if should_release_gpu_resource \{\s*self.release_gpu_resources\(\);/);
    const present = readFileSync(join(local,'src/present.rs'),'utf8');
    assert.match(present,/drop\(present.acquired_texture.take\(\)\);\s*return Ok\(Status::Lost\)/);
    assert.match(present,/drop\(present.acquired_texture.take\(\)\);\s*return Ok\(\(\)\)/);
    assert.match(present,/if device.is_valid\(\) \{ Err\(SurfaceError::from\(error\)\) \} else \{ Ok\(Status::Lost\) \}/);
    assert.match(present,/present.device.check_is_valid\(\)\?/);
    assert.equal(readFileSync(join(src,file),'utf8'),input);
    assert.deepEqual(readFileSync(join(cwd,'Cargo.lock')),lock);
    appendFileSync(join(local,file),'\n// damaged cache\n');
    assert.throws(()=>androidWgpuConfig(dir),/Unexpected wgpu-core source/);
  } finally {
    rmSync(dir,{recursive:true});
  }
});
