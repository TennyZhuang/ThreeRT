// Capture without timestamp queries, atomics or readbacks other than the
// actual PNG sequence. Evaluate the displayed RGB before encoding the reel.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { builds, dir, frameDir, frames, modes, references, root, run, scenes, settings, shot, work } from "./hybrid-sampling.ts";

const timingFile = join(dir,"sampling-timings.json");
assert.ok(existsSync(timingFile), "Run npm run bench:hybrid:sampling first");
const { timings: _runs, counters: _counts, ...timings } = JSON.parse(readFileSync(timingFile,"utf8"));
assert.deepEqual(builds(),timings.sha256,"Build changed after profiling");
assert.partialDeepStrictEqual(timings,{ ...settings, scenes, modes });
const all = [...modes,...references];
const identity = join(work,"source.json");
const source = { sha256:timings.sha256, adapter:timings.adapter, scenes, modes, references, ...settings };
const report = join(dir,"sampling-quality.json");
const stillIndex = frames-2;
if (!process.argv.includes("--analyze") && !process.argv.includes("--html")) {
  if (existsSync(identity)) unlinkSync(identity);
  for (const scene of scenes) for (const mode of all) {
    mkdirSync(frameDir(scene,mode),{recursive:true});
    for (let i=0; i<frames; i++) {
      const path = shot(scene,mode,i);
      if (existsSync(path)) unlinkSync(path);
    }
    const {adapter} = run(scene,mode,"capture");
    assert.equal(adapter,timings.adapter);
    for (let i=0; i<frames; i++) assert.ok(existsSync(shot(scene,mode,i)));
    console.log("captured",scene,mode);
  }
  assert.deepEqual(builds(),timings.sha256,"Build changed during capture");
  writeFileSync(identity,JSON.stringify(source));
}
assert.deepEqual(JSON.parse(readFileSync(identity,"utf8")),source,"Capture settings changed");

type Frame = Record<string,Buffer>;
function error(a:Buffer,b:Buffer,previousA:Buffer,previousB:Buffer) {
  let abs=0, sq=0, over=0, change=0;
  const length = a.length;
  for (let i=0; i<length; i+=3) {
    let largest = 0;
    for (let k=i; k<i+3; k++) {
      const difference = a[k]-b[k];
      largest = Math.max(largest, Math.abs(difference));
      abs += Math.abs(difference);
      sq += difference*difference;
      change += Math.abs(difference-(previousA[k]-previousB[k]));
    }
    if (largest>16) over++;
  }
  return {mae:abs/length,rmse:Math.sqrt(sq/length),over16:300*over/length,change:change/length};
}
type ErrorMetric = ReturnType<typeof error>;
async function evaluate() {
  type Pair = { scene:string; reference:string; mode:string };
  const quality: (Pair & ErrorMetric & { peak:number; last:ErrorMetric })[] = [];
  const raw: (Pair & { values:ErrorMetric[] })[] = [];
  for (const scene of scenes) {
    const pairs = references.flatMap(reference=>modes.map(mode=>({ reference,mode,values:[] as ErrorMetric[] })));
    let previous: Frame | undefined;
    for (let i=settings.warmup-1; i<=stillIndex; i++) {
      const current:Frame = {};
      await Promise.all(all.map(async mode=>{
        const { data,info } = await sharp(shot(scene,mode,i)).removeAlpha().raw().toBuffer({resolveWithObject:true});
        assert.deepEqual([info.width,info.height,info.channels],[1920,1080,3]);
        current[mode]=data;
      }));
      if (previous) for (const {reference,mode,values} of pairs) {
        values.push(error(current[mode],current[reference],previous[mode],previous[reference]));
      }
      previous=current;
    }
    for (const {reference,mode,values} of pairs) {
      assert.equal(values.length,settings.measured);
      raw.push({scene,reference,mode,values});
      const mean = (k: keyof ErrorMetric) => values.reduce((sum,s)=>sum+s[k],0)/values.length;
      quality.push({scene,reference,mode,mae:mean("mae"),rmse:mean("rmse"),over16:mean("over16"),change:mean("change"),
        peak:Math.max(...values.map(x=>x.mae)),last:values.at(-1)!});
      console.log(scene,reference,mode,mean("mae").toFixed(3),mean("change").toFixed(3));
    }
  }
  writeFileSync(report,JSON.stringify({source,timings,quality,raw,stillIndex}));
}
if (!process.argv.includes("--html")) await evaluate();
const {quality,source: recorded} = JSON.parse(readFileSync(report,"utf8"));
assert.deepEqual(recorded,source);
const images:Record<string,string> = {};
for (const scene of scenes) for (const mode of all) {
  const input = sharp(shot(scene,mode,stillIndex)).removeAlpha();
  const data = await input.webp({lossless:true,effort:3}).toBuffer();
  assert.ok((await input.raw().toBuffer()).equals(await sharp(data).raw().toBuffer()));
  images[scene+"-"+mode] = "data:image/webp;base64,"+data.toString("base64");
}
const html = readFileSync(join(root,"webgpu/sample/sampling.html"),"utf8");
const output = join(dir,"sampling.html");
writeFileSync(output,html.replace("__DATA__",()=>JSON.stringify({timings,quality,images,stillIndex})));
console.log("Offline comparison",output);
