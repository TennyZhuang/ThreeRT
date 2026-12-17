// Build-time only. The APK contains the resolved edges, never the publisher's
// import map. A different document at launch cannot authorize new code.
import { parseHTML } from 'linkedom';
import type { Modules } from '../runtime/modules.ts';
import type { QualityLadderSpec } from '../catalog/manifest.ts';
import { planModule } from './plan.ts';

const urlLike = /^(?:\.{1,2}\/|\/|[a-z][a-z0-9+.\-]*:)/i;
const unsafe = /[\\?#\s]|%(?:2e|2f|5c|25)|^\/\//i;

function mappings(html: string, base: URL) {
  const map = new Map<string, string | null>();
  if (!/importmap/i.test(html)) return map;
  const { document } = parseHTML(html);
  for (const tag of document.querySelectorAll('script[type="importmap" i]')) {
    if (tag.hasAttribute('src')) throw Error('Expected an inline import map');
    const data = JSON.parse(tag.textContent ?? '');
    if (data?.scopes && Object.keys(data.scopes).length) throw Error('Scoped import maps require bundling');
    const entries = data?.imports;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw Error('Invalid import map');
    for (const [name, target] of Object.entries(entries)) {
      const key = urlLike.test(name) ? new URL(name, base).href : name;
      if (!key || map.has(key)) throw Error('Invalid or duplicate import mapping ' + name);
      const valid = typeof target === 'string' && urlLike.test(target) && !unsafe.test(target)
        && (!name.endsWith('/') || target.endsWith('/'));
      map.set(key, valid ? new URL(target, base).href : null);
    }
  }
  return map;
}

export async function planGraph(html: string, playUrl: string, entry: string,
    read: (url: string) => Promise<Uint8Array>, geometry?: QualityLadderSpec['geometry']) {
  const base = new URL('.', playUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.port) throw Error('Invalid module origin');
  const map = mappings(html, base);
  const prefixes = [...map.keys()].filter(k => k.endsWith('/')).sort((a, b) => b.length - a.length);
  const modules: Modules = Object.create(null);
  const edges = new Map<string, string[]>();
  const pending = new Map<string, { url: URL; root: string }>();
  const deferred = new Map<string, Uint8Array>();
  const canonical = (url: URL) => url.href.startsWith(base.href) ? url.href.slice(base.href.length) : url.pathname;
  function add(url: URL, root: string) {
    if (url.origin !== base.origin || url.username || url.password || unsafe.test(url.pathname)
        || url.search || url.hash || !/\.m?js$/.test(url.pathname) || !url.href.startsWith(root)) {
      throw Error('Unexpected module outside its package: ' + url.pathname);
    }
    const key = canonical(url);
    if (!pending.has(key)) {
      if (pending.size >= 256) throw Error('Too many modules');
      pending.set(key, { url, root });
    }
    return key;
  }
  if (unsafe.test(entry) || add(new URL(entry, base), base.href) !== entry) throw Error('Invalid entry path');
  let total = 0;
  let cursor = 0;
  for (;;) {
    const batch = [...pending.entries()].slice(cursor, cursor + 4);
    cursor += batch.length;
    if (!batch.length) break;
    const loaded = await Promise.all(batch.map(([, item]) => read(item.url.href)));
    for (const [i, [path, { url, root }]] of batch.entries()) {
      total += loaded[i].byteLength;
      if (total > (64 << 20)) throw Error('Module graph too large');
      const { plan, children, dependsOnRenderer } = planModule(loaded[i], 'auto', geometry);
      if (dependsOnRenderer) deferred.set(path,loaded[i]);
      modules[path] = plan;
      const imports: string[] = [];
      edges.set(path, imports);
      const statics = new Set(plan.imports);
      for (const spec of children) {
        if (!spec || unsafe.test(spec)) throw Error('Invalid module specifier ' + spec);
        const key = urlLike.test(spec) ? new URL(spec, url).href : spec;
        const match = map.has(key) ? key : prefixes.find(k => key.startsWith(k));
        if (!match) {
          if (!urlLike.test(spec)) throw Error('Unmapped import ' + spec);
          const dep = add(new URL(spec, url), root);
          if (statics.has(spec)) imports.push(dep);
          continue;
        }
        const target = map.get(match);
        if (!target) throw Error('Blocked import ' + spec);
        const suffix = key.slice(match.length);
        const mapped = suffix ? new URL(suffix, target) : new URL(target);
        if (suffix && !mapped.href.startsWith(target)) throw Error('Import escapes mapped prefix ' + spec);
        // A mapped file can share same-directory chunks. The map grants no
        // access to a sibling package or the rest of the origin.
        const packageRoot = mapped.href.startsWith(base.href) ? base.href : new URL('.', target).href;
        const dep = add(mapped, packageRoot);
        if (statics.has(spec)) imports.push(dep);
        (plan.resolutions ??= Object.create(null))[spec] = mapped.pathname;
      }
    }
  }
  // The async module evaluator needs all static dependencies before it
  // can run a body. Dynamic imports deliberately do not create such edges.
  const active = new Set<string>();
  function check(path: string) {
    if (active.has(path)) throw Error('Cyclic static imports require a bundled entry');
    const deps = edges.get(path);
    if (!deps) return;
    active.add(path);
    for (const child of deps) check(child);
    active.delete(path);
    edges.delete(path);
  }
  for (const path of edges.keys()) check(path);
  const owners = Object.values(modules).filter(plan => plan.path);
  if (owners.length !== 1) throw Error('Expected one Three.js renderer in the module graph, found ' + owners.length);
  if (owners[0].path === 'migrated') {
    for (const [path, bytes] of deferred) {
      modules[path].edits = planModule(bytes, 'auto', { ...geometry, migratedGraph: true }).plan.edits;
    }
  }
  modules[entry].path = owners[0].path;
  return Object.fromEntries(Object.entries(modules).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
