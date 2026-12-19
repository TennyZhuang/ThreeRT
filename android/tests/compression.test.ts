import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {gzipSync,gunzipSync} from 'node:zlib';
import {buildSync} from 'esbuild';

const bundle=buildSync({
  stdin:{contents:"import {installNet} from './runtime/js/net.ts'; installNet();",
    resolveDir:fileURLToPath(new URL('../../',import.meta.url))},
  platform:'browser',bundle:true,format:'iife',write:false,
}).outputFiles[0].text;

function host(available=true){
  const gzip=(src:Uint8Array,decode:number)=>Uint8Array.from(decode?gunzipSync(src):gzipSync(src)).buffer;
  const guest:any={
    __boot:{url:'https://example.test/',width:960,height:540,dpr:1},
    __native:{sys:{gzip:available?gzip:undefined,now:()=>0},net:{
      setHandler(){},
      utf8Decode:(b:Uint8Array)=>new TextDecoder().decode(b),
      utf8Encode:(s:string)=>new TextEncoder().encode(s),
    }},
    ArrayBuffer,Uint8Array,TextDecoder,TextEncoder,
  };
  runInNewContext(bundle,guest);
  return guest;
}

test('a Blob can round-trip through a gzip stream, Response body and byte reader',async()=>{
  const g=host();
  const data=new g.Blob(['测试 ',new Uint8Array([0,1,255]).subarray(1)]);
  const stream=data.stream(),codec=new g.CompressionStream('gzip');
  const compressed=stream.pipeThrough(codec);
  assert.throws(()=>stream.getReader(),/locked/);
  assert.throws(()=>data.stream().pipeThrough(codec),/used/);
  const response=new g.Response(compressed);
  const file=new g.Blob(['HEAD',await response.arrayBuffer()]);
  assert.equal(response.bodyUsed,true);
  await assert.rejects(response.arrayBuffer(),/already read/);
  const reader=file.slice(4).stream().pipeThrough(new g.DecompressionStream('gzip')).getReader();
  assert.deepEqual((await reader.read()).value,await data.bytes());
  assert.equal((await reader.read()).done,true);
});

test('streams report corrupt input and do not announce missing native support',async()=>{
  const g=host();
  const stream=new g.Blob(['not compressed']).stream().pipeThrough(new g.DecompressionStream('gzip'));
  await assert.rejects(new g.Response(stream).arrayBuffer());
  assert.throws(()=>new g.CompressionStream('invalid'),/Unsupported/);
  assert.equal(host(false).CompressionStream,undefined);
});
