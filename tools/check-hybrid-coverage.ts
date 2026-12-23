// node tools/check-hybrid-coverage.ts [native hybrid host]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";

const root=resolve(import.meta.dirname,"..");
const host=resolve(process.argv[2]??join(root,"out/hybrid/threert-hybrid"+(process.platform==="win32"?".exe":"")));
const dir=join(root,"out/coverage");
mkdirSync(dir,{recursive:true});
const app=mkdtempSync(join(dir,"run-"));
function run(exe:string,args:string[],cwd:string) {
  const r=spawnSync(exe,args,{cwd,encoding:"utf8",timeout:180000,windowsHide:true});
  if(r.error)throw r.error;
  const log=r.stdout+r.stderr;
  assert.equal(r.status,0,log.slice(-1600));
  assert.doesNotMatch(log,/validation error|panicked|\[error\]/i);
  return log;
}
run(process.execPath,["tools/build.ts","--renderer","hybrid","--js-only","--entry",
  "webgpu/tests/entries/sparse-rays.ts","--quality","medium","--upscaler","off","--coverage-repair",
  "--ray-sampling","sobol","--diffuse-bounces","1","--denoiser","spatial","--out",app],root);
const src=readFileSync(join(app,"sample.js"),"utf8");
for(const mode of ["control","sparse","full","adaptive","cache"]) {
  const frames=join(app,mode);
  mkdirSync(frames);
  const settings:Record<string,unknown>={};
  if(mode==="control")settings.coverageRepair=false;
  if(mode==="full")settings.rayScale=1;
  if(mode==="adaptive")Object.assign(settings,{raySampling:"adaptive",denoiser:"temporal"});
  if(mode==="cache")Object.assign(settings,{raySampling:"adaptive",denoiser:"temporal",radianceCache:true});
  writeFileSync(join(app,"test.js"),"globalThis.testCoverage="+JSON.stringify(frames.replaceAll("\\","/"))+
    ";Object.assign(__native.sys,"+JSON.stringify(settings)+");\n"+src);
  const log=run(host,["--live","--runtime","runtime.js","--script","test.js","--frames","4",
    "--size","257x145","--timeout","150"],app);
  writeFileSync(join(app,mode+".log"),log);
  const repairs=mode==="sparse"||mode==="adaptive"||mode==="cache";
  if(mode==="cache")assert.match(log,/radiance cache true/);
  assert.ok(log.includes("coverage 0 "+(mode==="full"?257:129)+" "+(repairs?257*145*4+24:0)),log.slice(-600));
  for(let i=0;i<4;i++){
    const image=PNG.sync.read(readFileSync(join(frames,i+".png")));
    const x=i===1?1:0;
    let holes=0, peak=0, low=255;
    const read=(a:number,b:number)=>image.data[4*(b*image.width+a)]!;
    for(let y=2;y<143;y++)for(let p=1;p<255;p+=2) {
      const v=read(p+x,y);
      if(i!==2&&p===65)peak=Math.max(peak,v);
      else {low=Math.min(low,v);if(v<84)holes++;}
    }
    console.log(mode,i,{low,peak,holes});
    assert.ok(peak<30,"a physically dark receiver gained light");
    if(mode!=="control"||i===2)assert.equal(holes,0,"missing receiver");
    if(mode==="control"&&i===0)assert.ok(holes>16384,"fixture did not exercise the sparse grid");
  }
}
console.log("Sparse coverage passed",app);
