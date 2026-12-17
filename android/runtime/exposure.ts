// Extract only positive scalar factors from a single color path. Read uniforms at draw time.
const exposureCache=new WeakMap<object,WeakMap<object,{factors:any[];toneMapping:number|null}|null>>();

export function extractPassExposure(outputNode:any,pass:any):{scale:number;toneMapping:number|null}|null{
  if(!outputNode||typeof outputNode!=='object'||!pass||typeof pass!=='object')return null;
  let byPass=exposureCache.get(outputNode);
  if(!byPass)exposureCache.set(outputNode,byPass=new WeakMap());
  let cached=byPass.get(pass);
  if(cached===undefined){
    const colorTex=pass._textureNodes?.output??pass.getTextureNode?.('output');
    let renderOut:any=null;
    const stack=[outputNode],seen=new Set<any>();
    while(stack.length&&seen.size<2048){
      const n=stack.pop();
      if(!n||seen.has(n))continue;
      if(n.isRenderOutputNode&&n.colorNode){renderOut=n;break;}
      seen.add(n);
      if(n.isNode&&typeof n.getChildren==='function'){
        for(const c of n.getChildren())stack.push(c);
      }
    }
    if(!renderOut){
      cached=null;
    }else{
      const memo=new Map<any,any[]|null>(),visiting=new Set<any>();
      const isPosScalar=(n:any)=>
        (n?.type==='UniformNode'||n?.type==='ConstNode')&&
        typeof n.value==='number'&&Number.isFinite(n.value)&&n.value>0;
      const trace=(n:any):any[]|null=>{
        if(!n||typeof n!=='object')return null;
        if(n===pass||(colorTex&&n===colorTex))return [];
        if(memo.has(n))return memo.get(n)!;
        if(visiting.has(n))return null;
        visiting.add(n);
        let res:any[]|null=null;
        if(n.type==='SplitNode'){
          if(n.components!=='a'&&n.components!=='w')res=trace(n.node);
        }else if(n.type==='JoinNode'){
          res=trace(n.nodes?.[0]);
        }else if(n.type==='OperatorNode'&&n.op==='*'){
          const a=trace(n.aNode),b=trace(n.bNode);
          if(a&&!b)res=isPosScalar(n.bNode)?[...a,n.bNode]:a;
          else if(b&&!a)res=isPosScalar(n.aNode)?[...b,n.aNode]:b;
        }else if(n.type==='OperatorNode'&&n.op==='+'){
          res=trace(n.aNode)??trace(n.bNode);
        }else if(n.isTRAANode||n.type==='TRAANode'){
          res=trace(n.beautyNode);
        }else if(n.isPassTextureNode&&n.passNode&&n.passNode!==pass){
          res=trace(n.passNode);
        }else if(n.type==='BloomNode'||n.isBloomNode){
          res=null;
        }else if(n.node){
          res=trace(n.node);
        }else if(n.colorNode){
          res=trace(n.colorNode);
        }else if(n.textureNode){
          res=trace(n.textureNode);
        }else if(typeof n.getChildren==='function'){
          for(const c of n.getChildren()){
            const hit=trace(c);
            if(hit){res=hit;break;}
          }
        }
        visiting.delete(n);
        memo.set(n,res);
        return res;
      };
      const factors=trace(renderOut.colorNode);
      const tm=typeof renderOut.getToneMapping==='function'?renderOut.getToneMapping():renderOut._toneMapping;
      cached=factors?{factors,toneMapping:typeof tm==='number'&&tm>0?tm:null}:null;
    }
    byPass.set(pass,cached);
  }
  if(!cached)return null;
  let scale=1;
  for(let i=0;i<cached.factors.length;i++){
    const v=cached.factors[i]?.value;
    if(typeof v==='number'&&Number.isFinite(v)&&v>0)scale*=v;
  }
  return {scale,toneMapping:cached.toneMapping};
}
