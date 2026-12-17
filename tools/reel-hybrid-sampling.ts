// Frame-accurate comparisons from compare-hybrid-sampling.ts. The crop
// affects only the presentation. All measurements cover whole frames.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { createReel } from "./hybrid-reel.ts";
import { dir, scenes, settings, shot, work } from "./hybrid-sampling.ts";

const {timings,source} = JSON.parse(readFileSync(join(dir,"sampling-quality.json"),"utf8"));
assert.deepEqual(source,JSON.parse(readFileSync(join(work,"source.json"),"utf8")));
assert.partialDeepStrictEqual(source,{ ...settings,scenes });
const {push,finish} = createReel(join(dir,"sampling.mp4"));
const views: Record<string,[string,number,number]> = {
  circuit:["霓虹赛道",564,308], gallery:["瓷马画廊",4,868],
  kaleido:["万花筒",608,668], orrery:["星轨仪",1008,716],
};
const device = String(timings.adapter).replace("NVIDIA GeForce ","").replace(" (Vulkan)","")
  .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
async function card(scene: string, limit: number, index: number) {
  const find = (mode:string)=>timings.results.find(r=>r.scene===scene && r.mode===mode);
  const a=find("fixed-"+limit), b=find("adaptive-4");
  const average=(b.counts.reflectionSamples/b.counts.receivers).toFixed(2);
  const reduction=100*(1-b.gpu.p50/a.gpu.p50);
  const delta=(reduction>=0?"减少 ":"增加 ")+Math.abs(reduction).toFixed(1)+"%";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
    <rect width="100%" height="100%" fill="#0c1119"/>
    <g font-family="Microsoft YaHei, Segoe UI, sans-serif" fill="#f3f6fa">
      <text x="52" y="67" font-size="41" font-weight="bold">${views[scene][0]}</text>
      <text x="1868" y="64" text-anchor="end" font-size="26" fill="#a4b6c8">ThreeRT　 /　自适应光追　 0${index}　/　08</text>
      <path d="M52 96H1868 M52 956H1868" stroke="#2b3543" stroke-width="2"/>
      <rect x="52" y="128" width="8" height="32" rx="3" fill="#ffbd83"/>
      <text x="80" y="155" font-size="32" fill="#ffbd83">固定采样　/　反射 ${limit} 样本</text>
      <text x="948" y="155" text-anchor="end" font-size="32">${a.gpu.p50.toFixed(3)} ms</text>
      <rect x="972" y="128" width="8" height="32" rx="3" fill="#83efd3"/>
      <text x="1000" y="155" font-size="32" fill="#83efd3">自适应　/　反射平均 ${average} 样本</text>
      <text x="1868" y="155" text-anchor="end" font-size="32">${b.gpu.p50.toFixed(3)} ms</text>
      <text x="52" y="1006" font-size="30">自适应整帧 GPU 时间${delta}</text>
      <text x="1868" y="1005" font-size="24" text-anchor="end" fill="#a4b6c8">${device}　 /　1080p　 /　GPU 中位耗时　 /　半速回放</text>
      <text x="52" y="1050" font-size="23" fill="#a4b6c8">下方为角标区域的原像素细节。自适应同时调整阴影、环境遮蔽、间接漫反射与反射，每个受光点最多 4 个反射样本。</text>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer();
}
try {
  let index=0;
  for (const limit of [4,1]) for (const scene of scenes) {
    const [,x,y]=views[scene];
    const base=await card(scene,limit,++index);
    for (let i=settings.warmup;i<settings.warmup+settings.measured;i++) {
      await push(base,shot(scene,"fixed-"+limit,i),shot(scene,"adaptive-4",i),x,y);
    }
    console.log("encoded",scene,"fixed-"+limit);
  }
} finally {
  await finish();
}
