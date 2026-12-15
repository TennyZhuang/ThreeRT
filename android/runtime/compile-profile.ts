// Development profiling only. Count shader graph builds separately from GPU
// pipeline misses. Never send shader source, URLs, material names or scene data.
export function observeCompilation(renderer:any,boot:any){
  if(!boot?.diagnostic)return;
  const b=renderer.backend;
  const pipeline=b.createRenderPipeline;
  const make=b.createNodeBuilder;
  if(!pipeline||!make)return;
  const host=globalThis as any;
  const seen=new WeakMap<object,Map<number,number>>();
  const created=performance.now();
  let pending:string[]=[],total=0,graphs=0,ms=0,repeats=0;
  let limit=50,id=0;
  const post=(o:any)=>host.__androidPost?.(JSON.stringify({type:'diagnostic',compile:o}));
  b.createNodeBuilder=function(...args:any[]){
    const builder=make.apply(this,args);
    const build=builder.build;
    builder.build=function(...p:any[]){
      const t=performance.now();
      try{return build.apply(this,p);}
      finally{ms+=performance.now()-t;graphs++;}
    };
    return builder;
  };
  b.createRenderPipeline=function(ro:any,promises:any){
    const m=ro.material, obj=ro.object;
    let prior=seen.get(m);
    if(!prior)seen.set(m,prior=new Map());
    const key=ro.initialCacheKey;
    let sig=prior.get(key);
    if(!sig)prior.set(key,sig=++id);
    else repeats++;
    if(pending.length<8){
      const lights=ro.lightsNode?.getLights?.()?.length??0;
      const status=ro.context.textures===null?'d':ro.material.isShadowPassMaterial?'s':'t';
      pending.push([status+sig,obj.id,m.id,m.version,lights,ro.getNodeBuilderState().fragmentShader?.length??0].join('/'));
    }
    total++;
    return pipeline.call(this,ro,promises);
  };
  const draw=renderer.render;
  let depth=0;
  renderer.render=function(...args:any[]){
    const when=performance.now();
    depth++;
    try{return draw.apply(this,args);}
    finally{
      depth--;
      if((total||graphs)&&depth===0){
        if(limit-->0)post({t:Math.round(when-created),drawMs:Math.round(performance.now()-when),
          graphMs:Math.round(ms),graphs,pipelines:total,keysSeen:repeats,items:pending});
        pending=[];total=graphs=ms=repeats=0;
      }
    }
  };
}

// Development-only time accounting. Nested passes are charged to the outer
// call once. Bucket totals can overlap (draw includes a nested shadow pass).
export function observeWork(renderer:any,boot:any){
  if(!boot?.diagnostic)return;
  const now=()=>performance.now();
  const host=globalThis as any;
  let since=now(),count=0,root=0,frame=0;
  const buckets:Record<string,{sum:number,peak:number,n:number}>={};
  function measure(target:any,key:string,name:string){
    const run=target?.[key];
    if(typeof run!=='function')return;
    let depth=0;
    const b=buckets[name]={sum:0,peak:0,n:0};
    target[key]=function(...args:any[]){
      if(depth)return run.apply(this,args);
      depth++;
      const start=now();
      try{return run.apply(this,args);}
      finally{
        depth--;
        const cost=now()-start;
        b.n++;b.sum+=cost;
        if(cost>b.peak)b.peak=cost;
      }
    };
  }
  measure(renderer.drawingPipeline,'project','project');
  measure(renderer.drawingPipeline,'finishRenderList','sort');
  measure(renderer,'_renderObjects','objects');
  measure(renderer.backend,'beginRender','begin');
  measure(renderer.backend,'finishRender','finish');
  measure(renderer,'render','total');
  const render=renderer.render;
  renderer.render=function(...args:any[]){
    root++;
    try{return render.apply(this,args);}
    finally{
      if(--root===0){
        count++;
        const t=now();
        if(t-since>3200){
          const work:Record<string,any>={count,seq:++frame,ms:Math.round(t-since)};
          for(const [name,b] of Object.entries(buckets)){
            work[name]=[Math.round(b.sum*10)/10,Math.round(b.peak*10)/10,b.n];
            b.sum=b.peak=b.n=0;
          }
          host.__androidPost?.(JSON.stringify({type:'diagnostic',work}));
          since=t;count=0;
        }
      }
    }
  };
}
