// Small IndexedDB surface for hosted games with a native page store. One
// connection queue per page. A quota or I/O failure aborts the transaction
// without replacing either the previous snapshot or the in-memory records.
// Single-store transactions, inline string/number keys, equality indexes,
// structured data and binary Blobs. No cursors, key ranges or auto-increment.
type Key = string | number;
type Index = { name: string; keyPath: string };
type Store = { name: string; keyPath: string; indexes: Index[]; rows: [Key, any][] };
type Database = { name: string; version: number; stores: Store[] };

export interface RecordFiles {
  readDatabase(): ArrayBuffer | null;
  writeDatabase(bytes: Uint8Array): void;
}

const limit = 64 * 1024 * 1024;
const field = (v: any, key: string) => Object.hasOwn(v, key) ? v[key] : undefined;
const dataError = (code: string) => new DOMException(code, code);

function keyOf(key: unknown): Key {
  if (typeof key === 'string' || (typeof key === 'number' && Number.isFinite(key))) return key;
  throw dataError('DataError');
}

// User keys are always data, never serialization markers. Blob contents
// follow the UTF-8 metadata as raw bytes, outside SharedPreferences.
function wire(value: any, blobs: Blob[], seen = new Set()): any {
  if (value === undefined) return ['u'];
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Blob) return ['b', blobs.push(value) - 1];
  if (typeof value !== 'object' || seen.has(value)) throw dataError('DataCloneError');
  seen.add(value);
  try {
    if (Array.isArray(value)) return ['a', Array.from(value, v => wire(v, blobs, seen))];
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw dataError('DataCloneError');
    return ['o', Object.keys(value).map(k => [k, wire(value[k], blobs, seen)])];
  } finally {
    seen.delete(value);
  }
}

function unwire(value: any, blobs: Blob[]): any {
  if (!Array.isArray(value)) return value;
  switch (value[0]) {
    case 'u': return undefined;
    case 'b': {
      const blob = blobs[value[1]];
      if (!(blob instanceof Blob)) throw dataError('DataError');
      return blob;
    }
    case 'a': return value[1].map((v: any) => unwire(v, blobs));
    case 'o': return Object.fromEntries(value[1].map(([k, v]: [string, any]) => [k, unwire(v, blobs)]));
    default: throw dataError('DataError');
  }
}

function copy(value: any) {
  const blobs: Blob[] = [];
  return unwire(wire(value, blobs), blobs);
}

async function encode(data: Database[]): Promise<Uint8Array> {
  const blobs: Blob[] = [], values = wire(data, blobs);
  const header = new TextEncoder().encode(JSON.stringify([1, values, blobs.map(b => [b.size, b.type])]));
  const size = blobs.reduce((n, b) => n + b.size, header.byteLength + 4);
  if (size > limit) throw dataError('QuotaExceededError');
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  let offset = 4 + header.length;
  for (const blob of blobs) {
    bytes.set(new Uint8Array(await blob.arrayBuffer()), offset);
    offset += blob.size;
  }
  return bytes;
}

function decode(bytes: ArrayBuffer | null): Database[] {
  if (!bytes) return [];
  const length = new DataView(bytes).getUint32(0, true);
  const [version, values, parts] = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
  if (version !== 1 || !Array.isArray(parts)) throw dataError('DataError');
  let offset = 4 + length;
  const blobs = parts.map(([size, type]: [number, string]) => {
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > bytes.byteLength) throw dataError('DataError');
    const blob = new Blob([new Uint8Array(bytes, offset, size)], { type });
    offset += size;
    return blob;
  });
  const data = unwire(values, blobs);
  if (offset !== bytes.byteLength || !Array.isArray(data)) throw dataError('DataError');
  return data;
}

function signal(target: any, name: string, extra = {}) {
  target['on' + name]?.({ target, type: name, ...extra });
}

function order(a: Key, b: Key) {
  if (typeof a !== typeof b) return typeof a === 'number' ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

export function pageRecords(files: RecordFiles) {
  let databases: Database[] | undefined;
  let pending = Promise.resolve();
  function schedule(fn: () => Promise<void>) {
    // Return the request synchronously. Requests made in onsuccess join
    // that same transaction before its completion callback.
    pending = pending.then(fn, fn);
    pending.catch(() => {});
  }
  const load = () => databases ??= decode(files.readDatabase());
  async function save(next: Database[]) {
    files.writeDatabase(await encode(next));
    databases = next;
  }

  function connection(name: string, version: number) {
    let closed = false;
    let upgrading: Database | undefined;
    function current() {
      if (closed) throw dataError('InvalidStateError');
      const db = upgrading ?? load().find(d => d.name === name);
      if (!db || db.version !== version) throw dataError('InvalidStateError');
      return db;
    }
    const db = {
      name, version,
      close() { closed = true; },
      get objectStoreNames() {
        const names = current().stores.map(s => s.name).sort();
        return Object.assign(names, { contains: (value: string) => names.includes(value) });
      },
      createObjectStore(store: string, options: IDBObjectStoreParameters = {}) {
        if (!upgrading) throw dataError('InvalidStateError');
        if (db.objectStoreNames.includes(store)) throw dataError('ConstraintError');
        if (typeof options.keyPath !== 'string' || options.autoIncrement) throw dataError('NotSupportedError');
        const entry: Store = { name: store, keyPath: options.keyPath, indexes: [], rows: [] };
        upgrading.stores.push(entry);
        return {
          createIndex(index: string, keyPath: string, options: IDBIndexParameters = {}) {
            if (!upgrading) throw dataError('InvalidStateError');
            if (options.unique || options.multiEntry || typeof keyPath !== 'string') throw dataError('NotSupportedError');
            if (entry.indexes.some(i => i.name === index)) throw dataError('ConstraintError');
            entry.indexes.push({ name: index, keyPath });
          }
        };
      },
      transaction(scope: string | string[], mode = 'readonly') {
        const storeName = Array.isArray(scope) ? scope[0] : scope;
        if (Array.isArray(scope) && scope.length !== 1) throw dataError('NotSupportedError');
        if (mode !== 'readonly' && mode !== 'readwrite') throw dataError('NotSupportedError');
        const schema = current().stores.find(s => s.name === storeName);
        if (!schema) throw dataError('NotFoundError');
        const jobs: (() => void)[] = [];
        let active = true, aborted = false, changed = false;
        let rows: Store['rows'];
        function request(fn: () => any, write = false) {
          if (!active || aborted) throw dataError('TransactionInactiveError');
          if (write && mode !== 'readwrite') throw dataError('ReadOnlyError');
          const req: any = { result: undefined, error: null, transaction };
          jobs.push(() => {
            try { req.result = fn(); }
            catch (e) { req.error = e; signal(req, 'error'); throw e; }
            changed ||= write;
            signal(req, 'success');
          });
          return req;
        }
        function insert(value: any, add: boolean) {
          const record = copy(value), key = keyOf(field(record, schema!.keyPath));
          return request(() => {
            const i = rows.findIndex(([id]) => id === key);
            if (i >= 0 && add) throw dataError('ConstraintError');
            if (i >= 0) rows[i] = [key, record];
            else { rows.push([key, record]); rows.sort(([a], [b]) => order(a, b)); }
            return key;
          }, true);
        }
        const store = {
          name: storeName, keyPath: schema.keyPath,
          add: (value: any) => insert(value, true),
          put: (value: any) => insert(value, false),
          delete: (key: Key) => request(() => { rows = rows.filter(([id]) => id !== keyOf(key)); }, true),
          clear: () => request(() => { rows = []; }, true),
          get: (key: Key) => request(() => copy(rows.find(([id]) => id === keyOf(key))?.[1])),
          getAll: () => request(() => rows.map(([, v]) => copy(v))),
          count: () => request(() => rows.length),
          index(index: string) {
            const idx = schema!.indexes.find(i => i.name === index);
            if (!idx) throw dataError('NotFoundError');
            const match = (key: Key) => rows.filter(([, v]) => field(v, idx.keyPath) === keyOf(key));
            return {
              getAll: (key: Key) => request(() => match(key).map(([, v]) => copy(v))),
              get: (key: Key) => request(() => copy(match(key)[0]?.[1]))
            };
          }
        };
        const transaction: any = {
          db, mode, error: null, abort() { if (!active) throw dataError('InvalidStateError'); aborted = true; },
          objectStore(id: string) {
            if (id !== storeName) throw dataError('NotFoundError');
            return store;
          }
        };
        schedule(async () => {
          try {
            const data = load();
            const owner = data.find(d => d.name === name && d.version === version);
            const actual = owner?.stores.find(s => s.name === storeName);
            if (!actual) throw dataError('InvalidStateError');
            rows = actual.rows.slice();
            for (const run of jobs) { if (aborted) break; run(); }
            active = false;
            if (aborted) throw dataError('AbortError');
            if (changed) await save(data.map(d => d !== owner ? d : {
              ...d, stores: d.stores.map(s => s === actual ? { ...s, rows } : s)
            }));
          } catch (e) {
            active = false;
            transaction.error = e;
            try { if (!aborted) signal(transaction, 'error'); }
            finally { signal(transaction, 'abort'); }
            return;
          }
          signal(transaction, 'complete');
        });
        return transaction;
      }
    };
    return {
      db, upgrade(draft: Database, req: any, oldVersion: number) {
        upgrading = draft;
        try { signal(req, 'upgradeneeded', { oldVersion, newVersion: version }); }
        finally { upgrading = undefined; }
      }
    };
  }

  return {
    open(name: string, requested?: number) {
      if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1)) throw new TypeError('Invalid version');
      name = String(name);
      const req: any = { result: undefined, error: null };
      schedule(async () => {
        try {
          const data = load(), old = data.find(d => d.name === name);
          const version = requested ?? old?.version ?? 1;
          if (old && old.version > version) throw dataError('VersionError');
          const { db, upgrade } = connection(name, version);
          req.result = db;
          if (!old || old.version < version) {
            const draft: Database = { name, version, stores: copy(old?.stores ?? []) };
            upgrade(draft, req, old?.version ?? 0);
            await save([...data.filter(d => d !== old), draft]);
          }
        } catch (e) {
          req.result = undefined;
          req.error = e;
          signal(req, 'error');
          return;
        }
        signal(req, 'success');
      });
      return req;
    }
  };
}
