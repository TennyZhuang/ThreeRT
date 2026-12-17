import test from 'node:test';
import assert from 'node:assert/strict';
import {checkQuality} from '../tools/check-quality.ts';
import type {ThreeRTManifest} from '../catalog/manifest.ts';

const game: ThreeRTManifest = {
  schemaVersion: 1, id: 'org.example.render', name: 'Demo', version: '1.0.0',
  input: {gamepad: {needs: ['input.buttons']}},
  build: 1, entry: 'a.js', resolution: 900, quality: {gpu: [{localLights: 3}, {localLights: 1}]},
};

test('a release snapshot compares normalized quality independently of packaging', () => {
  const {resolution, ...old} = game;
  const legacy = {...old, quality: {...old.quality, maxResolution: resolution}};
  assert.equal(checkQuality(legacy, [{...game, version: '2.0.0', entry: 'production.js'}]), game.id);
  assert.throws(() => checkQuality({...game, resolution: 720}, [game]), /quality differs/);
  assert.throws(() => checkQuality({...game, quality: {gpu: [{localLights: 2}]}}, [game]), /quality differs/);
  assert.throws(() => checkQuality({...game, quality: {gpu: [{gpuLevel: 2}]}}, [game]), /unknown field/);
  assert.throws(() => checkQuality(game, [{...game, id: 'org.test.other'}]), /found 0/);
  assert.throws(() => checkQuality(game, [game, game]), /found 2/);
});

test('hosted IDs can differ only through an unambiguous published alias', () => {
  const author = {...game, aliases:['demo']};
  const hosted = {...game, id:'org.store.demo', origin:{slug:'demo'}} as ThreeRTManifest;
  assert.equal(checkQuality(author, [hosted]), author.id);
  assert.throws(() => checkQuality(author, [hosted, {...hosted,id:'org.store.other'}]), /found 2/);
  assert.throws(() => checkQuality({...author,aliases:['other']}, [hosted]), /found 0/);
  assert.throws(() => checkQuality(author, [hosted, {...game,resolution:720}]), /quality differs/);
});
