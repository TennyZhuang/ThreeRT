// node tools/check-hybrid-resolve.ts [path/to/threert-hybrid]
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {PNG} from "pngjs";

const root=resolve(import.meta.dirname,"..");
const host=resolve(process.argv[2]??join(root,"out/hybrid/threert-hybrid"+(process.platform==="win32"?".exe":"")));
const dir=join(root,"out/resolve");
mkdirSync(dir,{recursive:true});
const app=mkdtempSync(join(dir,"meter-"));
function run(exe:string,args:string[],cwd:string) {
  const result=spawnSync(exe,args,{cwd,encoding:"utf8",windowsHide:true,timeout:180000});
  if(result.error)throw result.error;
  const log=result.stdout+result.stderr;
  assert.equal(result.status,0,log.slice(-1800));
  assert.doesNotMatch(log,/validation error|panicked|\[error\]/i);
  return log;
}
run(process.execPath,["tools/build.ts","--renderer","hybrid","--js-only","--entry",
  "webgpu/tests/entries/resolve.ts","--out",app],root);
writeFileSync(join(app,"test.js"),"globalThis.resolveTest="+JSON.stringify(app.replaceAll("\\","/"))+";\n"+
  readFileSync(join(app,"sample.js"),"utf8"));
const log=run(host,["--live","--runtime","runtime.js","--script","test.js","--upscaler","off","--frames","42","--size","256x144","--timeout","150"],app);
writeFileSync(join(app,"resolve.log"),log);
const decode=(n:number)=>n<=10?n/(255*12.92):((n/255+.055)/1.055)**2.4;
for(let i=0;i<12;i++){
  const picture=PNG.sync.read(readFileSync(join(app,i+".png")));
  function rgb(x:number){
    const p=4*(72*picture.width+x);
    return [...picture.data.subarray(p,p+3)];
  }
  const [left,centre,right]=[83,128,173].map(rgb);
  console.log(i,left,centre,right);
  if(i>=10){
    assert.ok(Math.abs(decode(left[0])-(i===10?.125:.75))<.01);
    assert.ok(Math.abs(decode(right[0])-(i===10?.75:.125))<.01);
    continue;
  }
  const region=i<4?left:i<6?right:centre;
  assert.ok(region[0]>245&&region[1]<7,"Incorrect foreground at "+i);
  for(const sample of [left,centre,right]){
    assert.ok(sample[2]>252,"Alpha channel lost");
    if(sample!==region){
      assert.ok(sample[0]<6,"Old foreground at "+i);
      assert.ok(Math.abs(sample[1]-(i<6?221:0))<7,"Background did not recover at "+i);
    }
  }
}
const total=224*112;
const mean=new Float64Array(total),square=new Float64Array(total);
let low=255;
for(let i=24;i<42;i++){
  const picture=PNG.sync.read(readFileSync(join(app,i+".png")));
  let k=0;
  for(let y=16;y<128;y++)for(let x=16;x<240;x++){
    const red=picture.data[(y*picture.width+x)*4];
    if(i>=40)low=Math.min(red,low);
    else{
      const v=decode(red);
      mean[k]+=v/16;
      square[k]+=v*v/16;
    }
    k++;
  }
}
const instability=Math.sqrt(square.reduce((s,x,i)=>s+x-mean[i]*mean[i],0)/total);
const light=mean.reduce((s,x)=>s+x,0)/total;
const expected=decode(221)+(decode(21)-decode(221))*.925/(7*Math.cos(.468));
console.log("Fine coverage",{instability,light,expected,low});
assert.ok(instability<.037,"Subpixel detail alternated with the jitter sequence");
assert.ok(Math.abs(light-expected)<.044,"Static slats lost contrast");
assert.ok(low>=216,"History remained after the grille disappeared");
if(process.env.THREERT_HWRT==="1"){
  const shared=run(host,["--live","--mode","hybrid","--runtime","runtime.js","--script","test.js",
    "--frames","10","--size","256x144","--timeout","150","--upscaler","temporal","--render-scale","0.75"],app);
  writeFileSync(join(app,"display.log"),shared);
  // Force a budget step on timestamp-capable hardware, even on a tiny view.
  writeFileSync(join(app,"pressure.js"),"globalThis.resolvePressure=true;\n"+readFileSync(join(app,"sample.js"),"utf8"));
  const pressure=run(host,["--live","--mode","hybrid","--runtime","runtime.js","--script","pressure.js",
    "--frames","32","--size","256x144","--timeout","150","--upscaler","temporal",
    "--render-scale","0.75","--target-fps","1000000"],app);
  writeFileSync(join(app,"pressure.log"),pressure);
  assert.match(pressure,/Transferred lighting history 192 128|View timing unavailable/);
  assert.equal(shared.match(/Verified display resolve/g)?.length,10,"Expected a direct resolve on every frame");
  for(const [frame,x] of [[0,83],[4,173],[6,128],[8,128]]){
    const picture=PNG.sync.read(readFileSync(join(app,frame+".png")));
    const p=4*(72*picture.width+x);
    const [r,g,b]=picture.data.subarray(p,p+3);
    assert.ok(r>245&&g<7&&b>252,"Incorrect reconstructed foreground or alpha at "+frame);
  }
}
console.log("Verified motion, reset, render scale, fine geometry and roughness polarity in",app);
