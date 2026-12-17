// Compare matched --sequence PNGs. A still or over-smoothed output must
// pay for missing the motion in the reference, even when it barely flickers.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const { values } = parseArgs({options:{
  before:{type:"string"}, after:{type:"string"}, reference:{type:"string"},
  start:{type:"string",default:"1"}, frames:{type:"string",default:"20"},
  "from-y":{type:"string",default:"0"}, margin:{type:"string",default:"0"},
  help:{type:"boolean"},
}});
if (values.help) {
  console.log("node tools/compare-hybrid-motion.ts --before dir --after dir --reference dir [--start 1 --frames 20 --from-y 0 --margin 0]\n"+
    "Use matching 00000.png sequences. The first measured frame needs its predecessor. "+
    "Start the region at a fraction of the height, excluding the margin in pixels along all edges.");
  process.exit(0);
}
const {before,after,reference}=values;
assert.ok(before && after && reference,"Expected --before, --after and --reference directories");
const first=Number(values.start), frames=Number(values.frames), margin=Number(values.margin), y=Number(values["from-y"]);
assert.ok(Number.isSafeInteger(first) && first>0,"--start must allow reading the preceding frame");
assert.ok(Number.isSafeInteger(frames) && frames>0 && Number.isSafeInteger(first+frames),"Invalid --frames");
assert.ok(Number.isSafeInteger(margin) && margin>=0,"Invalid --margin");
assert.ok(y>=0 && y<1,"--from-y must be in [0,1)");
const load=(dir:string,t:number)=>PNG.sync.read(readFileSync(join(dir,String(t).padStart(5,"0")+".png")));
const initial=load(reference,first-1);
const {width,height}=initial;
const top=Math.max(margin,Math.floor(y*height)), bottom=height-margin, right=width-margin;
assert.ok(right>margin && bottom>top,"Empty sample region");
const take=(dir:string,t:number)=>{
  const image=load(dir,t);
  assert.ok(image.width===width && image.height===height,`Dimension mismatch in ${dir} at frame ${t}`);
  return image.data;
};
const candidates=[before,after].map(dir=>({dir,last:take(dir,first-1),spatial:0,temporal:0}));
let old=initial.data;
for (let t=first;t<first+frames;t++) {
  const ref=take(reference,t);
  for (const sample of candidates) {
    const now=take(sample.dir,t), prev=sample.last;
    let spatial=0,temporal=0;
    for (let row=top;row<bottom;row++) for (let x=margin;x<right;x++) {
      const offset=4*(row*width+x);
      let e=0,d=0;
      for(let i=offset;i<offset+3;i++) {
        const error=now[i]-ref[i];
        e=Math.max(e,Math.abs(error));
        d=Math.max(d,Math.abs(error-(prev[i]-old[i])));
      }
      spatial+=e;
      temporal+=d;
    }
    sample.spatial+=spatial;
    sample.temporal+=temporal;
    sample.last=now;
  }
  old=ref;
}
const count=frames*(right-margin)*(bottom-top);
const [a,b]=candidates.map(({spatial,temporal})=>({frameError:spatial/count,deltaError:temporal/count}));
console.log(JSON.stringify({width,height,first,frames,region:{left:margin,top,right,bottom},before:a,after:b,
  deltaReductionPercent:a.deltaError ? 100*(1-b.deltaError/a.deltaError):null},null,2));
