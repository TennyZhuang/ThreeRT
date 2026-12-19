import assert from 'node:assert/strict';
import test from 'node:test';
import {pageRecords, type RecordFiles} from '../runtime/records.ts';

function disk() {
  let data: ArrayBuffer | null = null;
  const files: RecordFiles = {
    readDatabase: () => data?.slice(0) ?? null,
    writeDatabase(bytes) { data = bytes.slice().buffer; }
  };
  return files;
}
function wait(req: any) {
  return new Promise<any>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function done(tx: any) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
async function open(files: RecordFiles, name = 'scores') {
  const req = pageRecords(files).open(name, 1);
  req.onupgradeneeded = () => req.result.createObjectStore('matches', {keyPath: 'id'}).createIndex('level', 'level');
  return wait(req);
}

test('recorded data survives a new page with nested keys, offsets and Blob bytes intact', async () => {
  const files = disk(), first = await open(files);
  const tx = first.transaction('matches', 'readwrite');
  const entries = tx.objectStore('matches');
  const pixels = new Uint8Array([22,0,2,255,33]).subarray(1, 4);
  const data = {id: 'a', level: 'hill', samples: [1,null,3], extra: undefined, file: new Blob([pixels], {type: 'video/webm'})};
  const found = entries.index('level').getAll('hill');
  found.onsuccess = () => {
    assert.deepEqual(found.result, []);
    entries.add(data);
    data.samples[0] = 7;
    entries.add({id: 'c', level: 'lake'});
    entries.add({id: 'b', level: 'hill'});
  };
  await done(tx);
  first.close();
  const next = await open(files);
  assert.ok(next.objectStoreNames.contains('matches'));
  const get = () => wait(next.transaction('matches').objectStore('matches').index('level').getAll('hill'));
  let rows = await get();
  assert.deepEqual(rows.map((r: any) => r.id), ['a', 'b']);
  assert.deepEqual(rows[0].samples, [1,null,3]);
  assert.equal(rows[0].file.type, 'video/webm');
  assert.deepEqual(new Uint8Array(await rows[0].file.arrayBuffer()), pixels);
  assert.equal(Object.hasOwn(rows[0], 'extra'), true);
  rows[0].samples[0] = 77;
  assert.equal((await get())[0].samples[0], 1);
  const change = next.transaction('matches', 'readwrite');
  change.objectStore('matches').put({...rows[0], pin:true});
  change.objectStore('matches').delete('b');
  await done(change);
  rows = await get();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pin, true);
});

test('queued writes read committed values and failed transactions never partially commit', async () => {
  const files = disk(), db = await open(files);
  const write = () => db.transaction('matches', 'readwrite');
  const read = () => wait(db.transaction('matches').objectStore('matches').getAll());
  const a = write(), b = write();
  a.objectStore('matches').add({id: 8});
  b.objectStore('matches').add({id: 2});
  await Promise.all([done(a), done(b)]);
  const duplicate = write();
  duplicate.objectStore('matches').delete(8);
  duplicate.objectStore('matches').add({id: 2});
  await assert.rejects(done(duplicate), {name: 'ConstraintError'});
  const abort = write();
  abort.objectStore('matches').clear();
  abort.abort();
  await assert.rejects(done(abort), {name: 'AbortError'});
  const diskError = write();
  diskError.objectStore('matches').clear();
  files.writeDatabase = () => { throw Error('disk full'); };
  await assert.rejects(done(diskError), /disk full/);
  assert.deepEqual(await read(), [{id: 2}, {id: 8}]);
  const recovered = await open(files);
  assert.deepEqual(await wait(recovered.transaction('matches').objectStore('matches').getAll()), await read());
});

test('indexed equality isolates database names and refuses unsupported versions and writes', async () => {
  const store = pageRecords(disk());
  const req = store.open('one', 2);
  req.onupgradeneeded = () => req.result.createObjectStore('t', {keyPath:'id'});
  const db = await wait(req);
  const tx = db.transaction('t');
  assert.throws(() => tx.objectStore('t').put({id:0}), {name:'ReadOnlyError'});
  assert.throws(() => db.transaction('bad'), {name:'NotFoundError'});
  const other = await wait(store.open('two'));
  assert.equal(other.objectStoreNames.length, 0);
  await assert.rejects(wait(store.open('one', 1)), {name:'VersionError'});
  const old = await wait(store.open('one'));
  assert.equal(old.version, 2);
  assert.ok(old.objectStoreNames.contains('t'));
});

test('invalid data cannot replace a snapshot when opening fails', async () => {
  let writes = 0;
  const api = pageRecords({readDatabase: () => new ArrayBuffer(3), writeDatabase() { writes++; }});
  await assert.rejects(wait(api.open('one')));
  assert.equal(writes, 0);
});
