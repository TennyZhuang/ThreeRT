// Time native pipeline submission, readiness and the first real render separately.
// An optional second host runs the same JS and the same fixture in alternating order.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const root = join(import.meta.dirname,"..");
const { values } = parseArgs({options:{
  out:{type:"string"}, baseline:{type:"string"}, trials:{type:"string",default:"7"},
}});
const trials = Number(values.trials);
assert.ok(Number.isSafeInteger(trials) && trials > 0,"Use --trials with a positive integer");
const out = resolve(values.out ?? join(root,"out/hybrid"));
const runtime = join(out,"runtime.js");
const folder = join(out,"compile-profile");
const script = join(folder,"compile-api.js");
const exe = process.platform === "win32" ? "threert-hybrid.exe" : "threert-hybrid";
const hosts = [
  ...(values.baseline ? [{name:"baseline",bin:join(resolve(values.baseline),exe)}] : []),
  {name:"current",bin:join(out,exe)},
];
for (const file of [runtime,...hosts.map(h=>h.bin)]) {
  assert.ok(existsSync(file),"Missing "+file+". Run node tools/build.ts --renderer hybrid");
}
mkdirSync(folder,{recursive:true});
await build({
  absWorkingDir:root,entryPoints:["webgpu/sample/compile-api-test.ts"],bundle:true,
  define:{__THREERT_SHOT_DIR__:JSON.stringify(folder)},format:"iife",target:"es2022",outfile:script,
});

const metrics = ["submit","max","ready","total","first"] as const;
type Times = Record<typeof metrics[number],number>;
const records: (Times & {host:string;trial:number})[] = [];
let adapter: string | undefined;
for (let i=0; i<trials; i++) {
  for (const host of i%2 ? [...hosts].reverse() : hosts) {
    const child = spawnSync(host.bin,["--runtime",runtime,"--size","641x401","--script",script],{
      cwd:root,encoding:"utf8",timeout:120000,windowsHide:true,env:{...process.env,THREERT_HWRT:"1"},
    });
    if (child.error) throw child.error;
    const log = child.stdout+child.stderr;
    assert.equal(child.status,0,log.slice(-1800));
    assert.doesNotMatch(log,/uncaptured|validation error|device lost|\[error\]/i);
    assert.match(log,/compile API checks passed/);
    const gpu = log.match(/\[hybrid\] (.+), hardware ray queries: true/);
    assert.ok(gpu,"This benchmark requires hardware ray queries");
    adapter ??= gpu[1];
    assert.equal(gpu[1],adapter);
    const timing = log.match(/compile timings (\{[^\n]+\})/);
    const first = log.match(/compile draw first compileAsync ([\d.eE+-]+)/);
    assert.ok(timing && first,"Missing timing records");
    const row: Times = {...JSON.parse(timing[1]),first:Number(first[1])};
    assert.ok(metrics.every(k=>Number.isFinite(row[k]) && row[k]>=0));
    records.push({host:host.name,trial:i+1,...row});
  }
}
function median(numbers:number[]) {
  const sorted = numbers.slice().sort((a,b)=>a-b);
  return (sorted[Math.floor(sorted.length/2)]+sorted[Math.floor((sorted.length-1)/2)])/2;
}
const medians = hosts.map(({name})=>{
  const runs = records.filter(r=>r.host===name);
  return {host:name,...Object.fromEntries(metrics.map(k=>[k,median(runs.map(t=>t[k]))]))};
});
writeFileSync(join(folder,"timings.json"),JSON.stringify({adapter,trials,unit:"ms",medians,records},null,2)+"\n");
console.log(adapter,trials,"trials per host, median ms");
console.table(medians);
