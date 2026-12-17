// Use the exact sequences measured by compare-hybrid-reflections.ts.
// Each 90-frame pair plays at half speed and includes a 1:1 pixel crop.
import { strict as assert } from "node:assert";
import { createReel } from "./hybrid-reel.ts";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";

const dir = join(import.meta.dirname,"../out/hybrid");
const work = resolve(process.env.THREERT_FILM_DIR || join(dir,"film"), "reflections");
const { timings, rings } = JSON.parse(readFileSync(join(dir,"reflection-quality.json"),"utf8"));
assert.deepEqual(timings.sha256,JSON.parse(readFileSync(join(work,"source.json"),"utf8")));
const {push,finish} = createReel(join(dir,"reflections.mp4"));
const W=1920, H=1080;
const mint = "#69e4d6", amber = "#ffb373", violet = "#c9b5ff", gray = "#a6b4c6";
// Fixed 1:1 crops spanning high-difference areas across both variants.
// They affect presentation only. The report measures every full frame.
const shots: Record<string,[string,number,number]> = {
  circuit:["霓虹赛道",564,308], gallery:["瓷马画廊",4,868],
  kaleido:["万花筒",608,668], orrery:["星轨仪",1008,716],
};
const result = (s:string,m:string)=>timings.results.find(r=>r.scene===s&&r.mode===m);
const frame = (s:string,m:string,i:number)=>join(work,s+"-"+m,String(i).padStart(5,"0")+".png");

async function card(scene: string, mode: string, index: number) {
  const ring = scene === "ring";
  const screen = mode === "screen-first";
  const accent = screen ? amber : violet;
  const title = ring ? "当橙环离开镜头" : shots[scene][0];
  const baseline = ring ? undefined : result(scene,"hardware");
  const other = ring ? undefined : result(scene,mode);
  const c = other?.counts;
  const cost = (r: any) => r ? r.gpu.p50.toFixed(2)+" ms" : "";
  const benefit = ring ? "" : (100 * (screen? c.screenHits/c.rays : c.reusedHits/c.hardwareHits)).toFixed(1)+"%";
  const device = timings.adapter.replace("NVIDIA GeForce ","").replace(" (Vulkan)","");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="100%" height="100%" fill="#0c1119"/>
    <g font-family="Microsoft YaHei, Segoe UI, sans-serif" fill="#f3f5f8">
      <text x="52" y="70" font-size="43" font-weight="bold">${title}</text>
      <text x="1868" y="65" text-anchor="end" font-size="25" fill="${gray}">ThreeRT　 /　反射对比　 ${String(index).padStart(2,"0")}　/　09</text>
      <path d="M52 98H1868 M52 960H1868" stroke="#2b3543" stroke-width="2"/>
      <rect x="52" y="132" width="8" height="32" rx="3" fill="${mint}"/>
      <text x="80" y="159" font-size="31" fill="${mint}">${ring?"Three.js 屏幕空间反射":"直接硬件光追"}</text>
      <text x="948" y="159" text-anchor="end" font-size="31">${cost(baseline)}</text>
      <rect x="972" y="132" width="8" height="32" rx="3" fill="${accent}"/>
      <text x="1000" y="159" font-size="31" fill="${accent}">${screen?"屏幕优先，必要时回退到硬件光追":"硬件求交后复用命中点颜色"}</text>
      <text x="1868" y="159" text-anchor="end" font-size="31">${cost(other)}</text>
      <text x="52" y="1008" font-size="29">${ring?"观察下方倒影。橙环完全出画后，右侧仍能追到它。":
        screen?"首段硬件查询减少 "+benefit:"首次命中着色减少 "+benefit}</text>
      <text x="1868" y="1007" fill="${gray}" font-size="24" text-anchor="end">${ring?"1280 × 720　 /　固定机位　 /　41 个位置":
        device+"　 /　1080p　 /　GPU 帧耗中位数　 /　半速回放"}</text>
      <text x="52" y="1050" fill="${gray}" font-size="22">上图为同帧全景，下图为角标区域的原像素细节</text>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer();
}

try {
  const first=await card("ring","screen-first",1);
  for(const [index,[pose]] of rings.positions.entries()) {
    const file=(m:string)=>join(dir,"coverage",pose+"-"+m+".png");
    const y=Math.round(315+199*index/(rings.positions.length-1));
    await push(first,file("ssr"),file("screen-first"),350,y,pose==="outside"?30:pose==="inside"?18:3);
  }
  let index=1;
  for(const scene of timings.scenes)for(const mode of timings.modes.slice(1)) {
    const base=await card(scene,mode,++index);
    const [,x,y]=shots[scene];
    for(let n=timings.warmup; n<timings.warmup+timings.measured; n++){
      await push(base,frame(scene,"hardware",n),frame(scene,mode,n),x,y);
    }
    console.log("encoded",scene,mode);
  }
} finally {
  await finish();
}
