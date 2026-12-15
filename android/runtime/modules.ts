// The catalog holds offsets, symbol names and digests, never a game's source or art.
// Offsets index UTF-16 code units in the *verified* publisher module. No game-specific regexes.
export type Edit = [start: number, end: number, code: string];
export interface ModulePlan {
  sha256: string;
  length: number;
  edits: Edit[];
  imports?: string[];
  exports?: [string, string][];
  path?: 'migrated' | 'webgpu';
  referenceOffset?: number;
}
export type Modules = Record<string, ModulePlan>;

// Keep the packaged base plan immutable. Optional edits share the same
// source offsets and must pass the same overlap and length checks.
export function withEdits(plan:ModulePlan, additions:Edit[]):ModulePlan {
  return {...plan, edits:[...plan.edits,...additions].sort((a,b)=>a[0]-b[0]||b[1]-a[1])};
}

export function applyPlan(source:string, plan:ModulePlan) {
  if (source.length !== plan.length) throw Error('Invalid module length');
  const segments:string[]=[];
  let offset=0;
  for(const [start,end,code] of plan.edits){
    if(start<offset || start>end || end>source.length) throw Error('Invalid module offsets');
    segments.push(source.slice(offset,start), code);
    offset=end;
  }
  segments.push(source.slice(offset));
  // Retain live bindings for code accessing the namespace (especially import()).
  for(const [name,local] of plan.exports??[]){
    segments.push('\nObject.defineProperty(__trtNS,'+JSON.stringify(name)+',{enumerable:true,get:()=>'+local+'});');
  }
  return segments.join('');
}

const AsyncFunction = Object.getPrototypeOf(async()=>{}).constructor;

export function moduleLoader(baseUrl:string, plans:Modules,
    verifiedRead:(url:string,sha:string)=>Promise<string>) {
  const base=new URL('.',baseUrl).href;
  const cache=new Map<string,Promise<Record<string,unknown>>>();
  function load(specifier:string, parent=base, ancestors:string[]=[]):Promise<Record<string,unknown>>{
    const url=new URL(specifier,parent).href;
    const path=url.slice(base.length);
    const plan=url.startsWith(base)&&Object.hasOwn(plans,path)?plans[path]:null;
    if(!plan) return Promise.reject(Error('Unknown module '+path.slice(0,100)));
    if(ancestors.includes(url)) return Promise.reject(Error('Cyclic static imports require a bundled entry'));
    const existing=cache.get(url);
    if(existing)return existing;
    const job=(async()=>{
      const [source,imports]=await Promise.all([
        verifiedRead(url,plan.sha256),
        Promise.all((plan.imports??[]).map(dep=>load(dep,url,[...ancestors,url])))
      ]);
      const body=applyPlan(source,plan);
      const namespace=Object.create(null);
      const meta=Object.freeze({url,resolve:(s:string)=>new URL(s,url).href});
      let evaluate;
      try {
        evaluate=new AsyncFunction('__trtMeta','__trtDeps','__trtNS','__trtLoad',
          '"use strict";\n'+body+'\n//# sourceURL='+url);
      } catch(error) {
        throw Error('Module '+path+' · '+String(error)+' · line '+(error as any)?.line);
      }
      await evaluate(meta,imports,namespace,(s:string)=>load(s,url));
      return Object.freeze(namespace);
    })();
    cache.set(url,job);
    return job;
  }
  return (entry:string)=>load(entry);
}
