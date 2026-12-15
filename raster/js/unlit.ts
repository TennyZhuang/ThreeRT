// A few fixed-color nodes are enough for thousands of otherwise identical
// small lights. Evaluate scalar/RGB arithmetic once per draw. A varying,
// texture, callback, custom node or unsupported operation keeps r187's path.
type Step={node:any,a?:number,b?:number,c?:number};
type Plan={steps:Step[]; values:Float64Array; result:number};
const cache=new WeakMap<object,Plan|null>();

function plan(root:any):Plan|null {
  const steps:Step[]=[];
  function add(node:any,depth:number):number {
    if(!node||depth>=8||steps.length>=24||node.updateType!=='none'||
       node.updateBeforeType!=='none'||node.updateAfterType!=='none')return -1;
    const kind=node.type;
    if(kind==='ConstNode'||kind==='UniformNode'){
      if(node.nodeType&&!['float','vec3','color'].includes(node.nodeType))return -1;
      return (steps.push({node})-1)*3;
    }
    const mix=kind==='MathNode'&&node.method==='mix';
    if(!mix&&(kind!=='OperatorNode'||!['*','+','-'].includes(node.op)))return -1;
    const a=add(node.aNode,depth+1),b=add(node.bNode,depth+1),c=mix?add(node.cNode,depth+1):0;
    if(a<0||b<0||c<0)return -1;
    return (steps.push({node,a,b,c})-1)*3;
  }
  const result=add(root,0);
  return result<0?null:{steps,result,values:new Float64Array(steps.length*3)};
}

export function unlitColor(m:any,g:any,out:Float32Array){
  if(!m?.isMeshBasicNodeMaterial||!m.colorNode?.isNode||m.transparent||m.vertexColors||
     !(g?.attributes?.position?.count<24000)||m.map||m.envMap||m.envNode||m.vertexNode||
     m.positionNode||m.fragmentNode||m.lightsNode||m.opacityNode||m.maskNode||m.alphaTestNode||
     m.depthNode||m.outputNode||m.contextNode||m.backdropNode||m.emissiveNode)return false;
  const root=m.colorNode;
  let p=cache.get(root);
  if(p===undefined){p=plan(root);cache.set(root,p);}
  if(!p)return false;
  const {steps,values:v,result:r}=p;
  for(let j=0,i=0;j<steps.length;j++,i+=3){
    const {node:n,a,b,c}=steps[j];
    if(n.updateType!=='none'||n.updateBeforeType!=='none'||n.updateAfterType!=='none')return false;
    if(a===undefined||b===undefined||c===undefined){
      const k=n.value;
      if(typeof k==='number')v[i]=v[i+1]=v[i+2]=k;
      else if(k?.isColor){v[i]=k.r;v[i+1]=k.g;v[i+2]=k.b;}
      else if(k?.isVector3){v[i]=k.x;v[i+1]=k.y;v[i+2]=k.z;}
      else return false;
    }else{
      if(n.aNode!==steps[a/3].node||n.bNode!==steps[b/3].node||
         (n.type==='MathNode'?n.method!=='mix'||n.cNode!==steps[c/3].node:
          n.op!=='*'&&n.op!=='+'&&n.op!=='-'))return false;
      for(let q=0;q<3;q++){
        const x=v[a+q],y=v[b+q];
        v[i+q]=n.op==='*'?x*y:n.op==='+'?x+y:n.op==='-'?x-y:x+(y-x)*v[c+q];
      }
    }
  }
  out[0]=v[r];out[1]=v[r+1];out[2]=v[r+2];
  return Number.isFinite(out[0])&&Number.isFinite(out[1])&&Number.isFinite(out[2]);
}
