import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import sharp from "sharp";

const W=1920, side=896, height=504, detail=206, fps=30;
async function panel(path: string, out: Buffer, x: number, left: number, top: number) {
  const { data,info }=await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject:true });
  assert.equal(info.channels,3);
  assert.ok(left+side<=info.width && top+detail<=info.height);
  const full=await sharp(data,{raw:info}).resize(side,height).raw().toBuffer();
  for (let i=0;i<height;i++) full.copy(out,3*((186+i)*W+x),3*i*side,3*(i+1)*side);
  // Four corners show where the detail below was sampled.
  const scale=side/info.width;
  for(const dx of [0,1])for(const dy of [0,1]) {
    const u=Math.round((left+dx*side)*scale) - dx;
    const v=Math.round((top+dy*detail)*scale) - dy;
    for(let i=0;i<15;i++)for(let j=0;j<2;j++)for(const axis of [0,1]){
      const px=x+u+(dx?-1:1)*(axis?j:i);
      const py=186+v+(dy?-1:1)*(axis?i:j);
      const at=(py*W+px)*3;
      for(let k=0;k<3;k++)out[at+k]=Math.round(out[at+k]*0.24+193);
    }
  }
  for (let i=0;i<detail;i++) {
    const start=3*((top+i)*info.width+left);
    data.copy(out,3*((720+i)*W+x),start,start+3*side);
  }
}

export function createReel(filename: string) {
  const ffmpeg = process.env.FFMPEG || "ffmpeg";
  const encoders = spawnSync(ffmpeg,["-hide_banner","-encoders"],{encoding:"utf8", windowsHide:true});
  assert.match(encoders.stdout ?? "",/libx264/,"Set FFMPEG to an executable with libx264");
  const film = spawn(ffmpeg, ["-loglevel","error","-y","-f","rawvideo","-pix_fmt","rgb24","-s","1920x1080",
    "-r",String(fps),"-i","-","-vf","scale=out_color_matrix=bt709,format=yuv420p","-an","-c:v","libx264",
    "-preset","fast","-crf","16","-colorspace","bt709","-color_primaries","bt709","-color_trc","bt709",
    "-movflags","+faststart",filename], { stdio:["pipe","ignore","inherit"],windowsHide:true });
  const done = once(film,"close");
  async function push(base: Buffer, a: string, b: string, x: number, y: number, repeat=1) {
    const out=Buffer.from(base);
    await Promise.all([panel(a,out,52,x,y),panel(b,out,972,x,y)]);
    for(let i=0;i<repeat;i++)if(!film.stdin.write(out))await once(film.stdin,"drain");
  }
  async function finish() {
    film.stdin.end();
    assert.equal((await done)[0],0);
    console.log("Wrote",filename);
  }
  return {push,finish};
}
