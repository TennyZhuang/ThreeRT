// npm run prepare:catalog in android/ updates the signed-in-APK module plan.
// Downloads stay in memory. This command doesn't produce archives of publisher content.
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { planModule } from './plan.ts';
import type { Modules } from '../runtime/modules.ts';
import { createHash } from 'node:crypto';

const games=JSON.parse(await readFile(new URL('../catalog/land.json',import.meta.url),'utf8'));
const output=new URL('../catalog/modules.json',import.meta.url);
const curl=promisify(execFile);
const download=async (url:string)=>(await curl('curl',['-fsS','--compressed','--proto','=https','--retry','2','--max-time','45',url],{encoding:'buffer',maxBuffer:16<<20})).stdout;
type Game={slug:string,playUrl:string,entry:string,entrySha256:string,renderer:string,trial:string};

// A few otherwise immutable versioned JSON resources use a millisecond
// cache buster. Keep exact content digests so the device can recognize
// those public, timestamped reads across restarts. No body is packaged.
const metadata:Record<string,string[]>={
  anatomy:['things.json','assets.json'],
  bull:['things.json','assets.json',...[1,2,3].map(i=>'models/arena/tree-'+i+'-clumps.json')],
};
async function pinMetadata(game:Game,base:URL) {
  const paths=metadata[game.trial];
  if (!paths) return {};
  const pairs=await Promise.all(paths.map(async name=>{
    const url=new URL(name,base);
    const data=await download(url.href);
    JSON.parse(data.toString('utf8'));
    const variant=await download(url.href+'?v='+Date.now());
    if(!data.equals(variant))throw Error('Time-dependent game manifest: '+name);
    return [name,createHash('sha256').update(data).digest('hex')];
  }));
  return {metadata:Object.fromEntries(pairs)};
}
async function prepare(game:Game){
  const base=new URL('.',game.playUrl);
  if(base.protocol!=='https:'||!base.hostname.endsWith('.meshy.art'))throw Error('Invalid catalog host');
  const modules:Modules={};
  const work=[game.entry];
  const html=await download(game.playUrl);
  while(work.length){
    const paths=[...new Set(work.splice(0,4))].filter(k=>!Object.hasOwn(modules,k));
    await Promise.all(paths.map(async path=>{
      const url=new URL(path,base);
      if(!url.href.startsWith(base.href)||!url.pathname.endsWith('.js'))throw Error('Unexpected module '+path);
      const {plan,children}=planModule(await download(url.href),path===game.entry?game.renderer:undefined,path===game.entry?game.trial:undefined);
      if(path===game.entry&&plan.sha256!==game.entrySha256)throw Error('Catalog digest changed '+game.slug);
      modules[path]=plan;
      for(const child of children){
        const dep=new URL(child,url);
        if(!dep.href.startsWith(base.href))throw Error('Import escaped version '+game.slug);
        work.push(dep.href.slice(base.href.length));
      }
    }));
  }
  console.log(game.slug, modules[game.entry].path, Object.keys(modules).length,'modules');
  return {
    slug:game.slug,
    html:createHash('sha256').update(html).digest('hex'),
    ...await pinMetadata(game,base),
    modules:Object.fromEntries(Object.entries(modules).sort(([a],[b])=>a<b?-1:a>b?1:0))
  };
}

const data=await Promise.all([...games.games,...games.supplemental.slice(0,1)].map(prepare));
const json=JSON.stringify(Object.fromEntries(data.map(({slug,...p})=>[slug,p])),null,2)+'\n';
if(process.argv.includes('--check')){
  if(await readFile(output,'utf8')!==json)throw Error('Module plans differ. Inspect and refresh catalog.');
}else await writeFile(output,json);
