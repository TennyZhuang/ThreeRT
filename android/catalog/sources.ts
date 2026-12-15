// Node-only. Use the same roster for admission, plan preparation, previews and the APK.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {TitleInput} from './capabilities.ts';
import type {Entry} from '../tools/plan-cache.ts';

type Listing = {slug:string; title:string; input?:TitleInput; badge?:string};
export type Hosted = Entry & Listing & {shortTitle:string; trial:string};
type Source = {id:string; name?:string; default?:boolean; kind:string; url?:string; updated?:string};
type Config = Source & {catalog?:string; games?:Listing[]};
type Feed<T> = {games:T[]; supplemental?:T[]; pinned?:T[]};

function installed<T>(feed:Feed<T>):T[] {
  return [...feed.games, ...(feed.supplemental ?? []).slice(0,1), ...(feed.pinned ?? [])];
}

export function readSources(root=import.meta.dirname) {
  const read=(file:string)=>JSON.parse(readFileSync(join(root,file),'utf8'));
  const config:Config[]=read('sources.json').sources;
  const sources:Source[]=[], games:(Listing & {source:string})[]=[];
  const hosted:(Hosted & {source:string})[]=[];
  for (const {catalog:file,games:listed=[],...source} of config) {
    if (file) {
      const feed:Feed<Hosted> & {provider:string; source:string; asOf?:string}=read(file);
      source.name??=feed.provider;
      source.url??=feed.source;
      if (feed.asOf) source.updated=new Date(feed.asOf).toLocaleDateString('en-US',
        {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
      for (const entry of installed(feed)) {
        const game={...entry, source:source.id};
        if (game.roomRequired) game.badge='Room required';
        else if (entry===feed.supplemental?.[0]) game.badge='Solo benchmark';
        hosted.push(game);
        games.push(game);
      }
    } else {
      for (const entry of listed) games.push({...entry,source:source.id});
    }
    sources.push(source);
  }
  const defaults=sources.filter(s=>s.default);
  if (defaults.length!==1) throw Error('catalog/sources.json needs exactly one default source');
  if (new Set(games.map(g=>g.slug)).size!==games.length) throw Error('Duplicate game slug in configured sources');
  return {catalog:{provider:defaults[0].name,sources,games},hosted};
}
