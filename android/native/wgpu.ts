// Android builds only. Backport the upstream Device::lose fix to wgpu-core
// 25.0.2. A failed Vulkan submit holds a read guard. Eager destruction there
// waits forever on its own write lock. Device::maintain already drops both
// guards before running deferred destruction.
// https://github.com/gfx-rs/wgpu/commit/c13fc3d14187bc07dc17d5b9c7f7bc8bb6daf007
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
        renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, sep} from 'node:path';

const original = 'b46a5fd401eac357b143844844e73202dcb39398a93a6a5bbc84c7ffb146f8d0';
const patched = 'c51607aa869baba1ea436dbd9abdfafadd2b9193f7f30638c4811481b7d2665d';
const crate = 'f7b882196f8368511d613c6aeec80655160db6646aebddf8328879a88d54e500';
const here = import.meta.dirname;

// Hash names and bytes independently of archive timestamps and host paths.
// Cargo creates .cargo-ok after verifying and unpacking the locked archive.
function verifyTree(dir:string, expected:string) {
  const hash = createHash('sha256');
  const files = new Map<string, Buffer>();
  for (const name of readdirSync(dir,{recursive:true,encoding:'utf8'}).map(n=>n.split(sep).join('/')).sort()) {
    if (name === '.cargo-ok') continue;
    const path = join(dir,name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw Error('Invalid wgpu-core source entry ' + name);
    const bytes = readFileSync(path);
    hash.update(name).update('\0').update(createHash('sha256').update(bytes).digest());
    files.set(name,bytes);
  }
  const digest = hash.digest('hex');
  if (digest !== expected) throw Error('Unexpected wgpu-core source in ' + dir + ' (' + digest + ')');
  return files;
}

// Cargo path overrides preserve the original lockfile and dependency graph.
// The generated source lives below this workspace's ignored target directory.
export function androidWgpuConfig(target = join(here,'target')) {
  const lock = readFileSync(join(here,'Cargo.lock'),'utf8').replaceAll('\r\n','\n');
  if (!lock.includes('name = "wgpu-core"\nversion = "25.0.2"\n' +
    'source = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "' + crate + '"')) {
    throw Error('Review Android Device::lose backport after upgrading wgpu-core');
  }
  const dest = join(target,'wgpu-core-25.0.2-' + patched.slice(0,12));
  if (!existsSync(dest)) {
    const data = execFileSync('cargo',['metadata','--locked','--format-version','1',
      '--filter-platform','aarch64-linux-android'], {cwd:here,encoding:'utf8',maxBuffer:32*1024*1024});
    const pkg = JSON.parse(data).packages.find((p:any) => p.name==='wgpu-core' && p.version==='25.0.2');
    if (!pkg) throw Error('Review Android Device::lose backport after upgrading wgpu-core');
    const files = verifyTree(dirname(pkg.manifest_path),original);
    const path = 'src/device/resource.rs';
    const fixed = files.get(path)!.toString('utf8')
      .replace('\n        // Eagerly release GPU resources.\n        self.release_gpu_resources();\n','')
      .replace('pub(crate) fn release_gpu_resources(&self)', 'fn release_gpu_resources(&self)');
    files.set(path,Buffer.from(fixed));
    // ThreeRT Android adaptation. wgpu 25 treats Err from present/discard as
    // fatal, even when the device-lost callback has already notified the host.
    // Retire a lost surface with the status the API expects. Keep every error
    // on a still-valid device intact (including rendering validation errors).
    const presentation = 'src/present.rs';
    const surface = files.get(presentation)!.toString('utf8')
      .replace('        device.check_is_valid()?;\n        let queue = device.get_queue().unwrap();',
        '        if !device.is_valid() {\n' +
        '            drop(present.acquired_texture.take());\n' +
        '            return Ok(Status::Lost);\n        }\n        let queue = device.get_queue().unwrap();')
      .replace('        device.check_is_valid()?;\n\n        let texture = present',
        '        if !device.is_valid() {\n' +
        '            drop(present.acquired_texture.take());\n' +
        '            return Ok(());\n        }\n\n        let texture = present')
      .replace('                    Err(SurfaceError::from(device.handle_hal_error(err)))',
        '                    let error = device.handle_hal_error(err);\n' +
        '                    if device.is_valid() { Err(SurfaceError::from(error)) } else { Ok(Status::Lost) }');
    files.set(presentation,Buffer.from(surface));
    mkdirSync(dirname(dest),{recursive:true});
    const temp = mkdtempSync(dest + '.');
    try {
      for (const [name,bytes] of files) {
        const output = join(temp,name);
        mkdirSync(dirname(output),{recursive:true});
        writeFileSync(output,bytes);
      }
      verifyTree(temp,patched);
      try {
        renameSync(temp,dest);
      } catch (error) {
        // Another parallel build may have populated this cache first.
        if (!existsSync(dest)) throw error;
      }
    } finally {
      if (existsSync(temp)) rmSync(temp,{recursive:true});
    }
  }
  verifyTree(dest,patched);
  return 'paths=' + JSON.stringify([dest]);
}
