import {test} from 'node:test';
import assert from 'node:assert/strict';
import NodeUniformsGroup from 'three/src/renderers/common/nodes/NodeUniformsGroup.js';
import WebGPUBindingUtils from 'three/src/renderers/webgpu/utils/WebGPUBindingUtils.js';
import {installUniformUploads} from '../../runtime/uniforms.ts';

function example(tune = 'handheld') {
  const group = new NodeUniformsGroup('camera', {});
  const storage = new ArrayBuffer(352);
  const data = new Float32Array(storage, 16, 76);
  group._buffer = data;
  // Two adjacent matrices with one 16-byte gap in the CPU-owned group.
  group.addUpdateRange(8,12);
  group.addUpdateRange(24,16);
  const target = {usage:72, size:data.byteLength, mapState:'unmapped'};
  const writes = [];
  const bytes = new Uint8Array(storage,16,data.byteLength);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 97 + 11) & 255;
  const gpu = bytes.slice();
  gpu.fill(0,32,80);
  gpu.fill(0,96,160);
  const queue = {
    writeBuffer(buffer,dst,source,offset,size) {
      assert.equal(buffer,target);
      assert.equal(dst % 4,0);
      assert.equal(source,data);
      assert.equal(dst,offset * 4);
      writes.push([dst,size * 4]);
      gpu.set(new Uint8Array(source.buffer,source.byteOffset + offset * 4,size * 4),dst);
    }
  };
  let fallbacks = 0;
  const backend = {
    isWebGPUBackend:true, device:{queue},
    get:binding=>{assert.equal(group,binding);return {buffer:target};},
    updateBinding(binding) {
      fallbacks++;
      if (this.bindingUtils) this.bindingUtils.updateBinding(binding);
    }
  };
  const renderer = {backend};
  installUniformUploads(renderer,{tune});
  installUniformUploads(renderer,{tune});
  return {backend,group,bytes,gpu,writes,target,fallbacks:()=>fallbacks};
}

test('generated matrix ranges match stock r187 exactly including padding and view offset', () => {
  const stock = example('stock'), tuned = example();
  for (const {backend, group, bytes, gpu} of [stock,tuned]) {
    backend.bindingUtils = new WebGPUBindingUtils(backend);
    backend.updateBinding(group);
    assert.deepEqual(gpu,bytes);
    assert.deepEqual(group.updateRanges,[{start:8,count:12},{start:24,count:16}]);
  }
  assert.deepEqual(stock.writes,[[32,48],[96,64]]);
  assert.deepEqual(tuned.writes,[[32,128]]);
  assert.deepEqual(stock.gpu,tuned.gpu);
  assert.equal(tuned.fallbacks(),0);
});

test('leave user, mapped, storage and non-uniform updates under their original owner', () => {
  for (const mutate of [
    ({group})=>{group.isNodeUniformsGroup=false;},
    ({group})=>{group.isNodeUniformBuffer=true;},
    ({group})=>{group.isUniformBuffer=false;},
    ({group})=>{group.isStorageBuffer=true;},
    ({group})=>{group._buffer=new Uint32Array(76);},
    ({group})=>{group._buffer=new Float32Array(2048);},
    ({target})=>{target.usage|=128;}, // STORAGE
    ({target})=>{target.usage|=4;}, // COPY_SRC
    ({target})=>{target.mapState='pending';},
    ({target})=>{target._destroyed=true;},
    ({target})=>{target.size=32;},
    ({group})=>{group.updateRanges.pop();},
    ({group})=>{group.updateRanges.reverse();},
    ({group})=>{group.updateRanges[1].start=19;},
    ({group})=>{group.updateRanges[1].start=53;},
    ({group})=>{group.updateRanges[0].start=.5;},
    ({group})=>{group.updateRanges[0].count=-1;},
    ({group})=>{group.updateRanges[1].count=128;},
  ]) {
    const e = example();
    mutate(e);
    e.gpu.fill(255,80,96);
    e.backend.updateBinding(e.group);
    assert.equal(e.fallbacks(),1);
    assert.equal(e.writes.length,0);
    assert.ok(e.gpu.slice(80,96).every(x=>x===255));
  }
});
