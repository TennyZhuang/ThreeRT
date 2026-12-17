// Prove a complete Rodrigues rotation of two packed vec3 streams. Only
// arithmetic, local temporaries, the two trig operations and the six output
// stores are allowed. Preserve grouping (including the dot product) because
// an algebraically equivalent expression can differ after f32 rounding.
import type {Edit} from '../runtime/modules.ts';

const name=(n:any):string|undefined=>n?.type==='Identifier'?n.name:undefined;
const binary=(op:string,a:string,b:string)=>'('+a+op+b+')';
const mul=(a:string,b:string)=>a<b?binary('*',a,b):binary('*',b,a);
const add=(a:string,b:string)=>binary('+',a,b);
const sub=(a:string,b:string)=>binary('-',a,b);
const lanes=[0,1,2];
const triple=(v:string)=>lanes.map(i=>v+'['+i+']');

function rotated(input:string,k:string,angle:string,pivot?:string) {
  const x=triple(input),u=triple(k),p=pivot&&triple(pivot);
  const v=x.map((value,i)=>p?sub(value,p[i]):value);
  const dot=v.map((value,i)=>mul(u[i],value)).reduce(add);
  const sin='sin'+angle,cos='cos'+angle;
  return lanes.map(i=>{
    const j=(i+1)%3,l=(i+2)%3;
    const cross=sub(mul(u[j],v[l]),mul(u[l],v[j]));
    const term=mul(v[i],cos);
    return add(add(p?add(p[i],term):term,mul(cross,sin)),mul(mul(u[i],dot),sub('1',cos)));
  });
}

export function planRotation(loop:any,edits:Edit[]){
  const init=loop.init,body=loop.body.body,test=loop.test,step=loop.update;
  if(init?.kind!=='let'||!Array.isArray(body)||!body.length||test?.operator!=='<'||
     step?.operator!=='++'||init.declarations.length>2)return;
  const [counter,limit]=init.declarations;
  const idx=name(counter.id);
  if(!idx||['globalThis','Math'].includes(idx)||counter.init?.value!==0||name(test.left)!==idx||name(step.argument)!==idx)return;
  if(limit&&(!name(limit.id)||['globalThis','Math'].includes(name(limit.id)!)||name(limit.id)!==name(test.right)))return;
  const bound=limit?limit.init:test.right;
  const weights=name(bound?.object);
  if(!weights||bound.computed||name(bound.property)!=='length'||bound.optional)return;
  const locals=new Map<string,string>([[idx,'#']]);
  const arrays=new Set<string>(),scalars=new Set<string>();
  const stores=new Map<string,string>(),copies=new Map<string,string>();
  const base=mul('#','3');
  const indices=[base,add(base,'1'),add(base,'2')];
  let budget=800,angle:string|undefined;
  function expr(node:any):string|undefined{
    if(!node||--budget<0)return;
    if(node.type==='Literal'&&[0,1,2,3].includes(node.value))return String(node.value);
    if(node.type==='Identifier'){
      if(locals.has(node.name))return locals.get(node.name);
      scalars.add(node.name);
      return '$'+node.name;
    }
    if(node.type==='MemberExpression'&&node.computed&&!node.optional&&name(node.object)){
      const variable=node.object.name;
      if(locals.has(variable))return;
      const index=expr(node.property);
      if(index==='#'&&variable===weights)return '@';
      const lane=index?indices.indexOf(index):-1;
      if(lane<0)return;
      arrays.add(variable);
      return variable+'['+lane+']';
    }
    if(node.type==='BinaryExpression'){
      const a=expr(node.left),b=expr(node.right);
      if(!a||!b||a.length+b.length>1600)return;
      if(node.operator==='*')return mul(a,b);
      if(node.operator==='+')return add(a,b);
      if(node.operator==='-')return sub(a,b);
    }
    if(node.type==='CallExpression'&&!node.optional&&name(node.callee.object)==='Math'&&
       !node.callee.computed&&!node.callee.optional&&['sin','cos'].includes(name(node.callee.property)!)&&node.arguments.length===1){
      const value=expr(node.arguments[0]);
      if(!value||angle&&angle!==value)return;
      angle=value;
      return node.callee.property.name+value;
    }
  }
  function assign(stmt:any,target:Map<string,string>) {
    if(stmt.type!=='ExpressionStatement')return false;
    const x=stmt.expression;
    for(const n of x.type==='SequenceExpression'?x.expressions:[x]){
      if(n.type!=='AssignmentExpression'||n.operator!=='='||n.left.type!=='MemberExpression')return false;
      const key=expr(n.left),value=expr(n.right);
      if(!key||!value||target.has(key))return false;
      target.set(key,value);
    }
    return true;
  }
  let zero:string|undefined;
  for(const stmt of body){
    if(stmt.type==='VariableDeclaration'&&['let','const'].includes(stmt.kind)){
      for(const d of stmt.declarations){
        const key=name(d.id),value=expr(d.init);
        if(!key||!value||locals.has(key)||key==='Math'||value.length>1800)return;
        locals.set(key,value);
      }
    }else if(stmt.type==='IfStatement'&&!stmt.alternate&&stmt.test.operator==='==='&&
      stmt.test.right.value===0&&stmt.consequent.type==='BlockStatement'&&!zero&&!stores.size){
      zero=expr(stmt.test.left);
      const branch=stmt.consequent.body,last=branch.at(-1);
      if(!zero||last?.type!=='ContinueStatement'||last.label||
        !branch.slice(0,-1).every((s:any)=>assign(s,copies)))return;
    }else if(!assign(stmt,stores))return;
  }
  if(stores.size!==6||zero&&copies.size!==6||scalars.size!==1||arrays.size!==6)return;
  const [scale]=scalars;
  if(angle!==mul('@','$'+scale)||zero&&angle!==zero)return;
  // A temporary may not mask a binding passed to the native branch.
  const inputs=[...arrays,weights,scale];
  if(new Set(inputs).size!==8||inputs.some(v=>locals.has(v)||v===name(limit?.id)||v==='Math'||v==='globalThis'))return;
  const outputs=[...arrays].filter(v=>stores.has(v+'[0]'));
  if(outputs.length!==2)return;
  const reads=[...arrays].filter(v=>!outputs.includes(v));
  function matches(dst:string,src:string,axis:string,pivot?:string){
    const values=rotated(src,axis,angle!,pivot);
    return triple(dst).every((key,i)=>stores.get(key)===values[i]&&(!zero||copies.get(key)===triple(src)[i]));
  }
  for(const out of outputs)for(const normal of reads)for(const axis of reads){
    if(axis===normal||!matches(out,normal,axis))continue;
    const dst=outputs.find(v=>v!==out)!;
    const remaining=reads.filter(v=>v!==normal&&v!==axis);
    for(const pivot of remaining){
      const src=remaining.find(v=>v!==pivot)!;
      if(!matches(dst,src,axis,pivot))continue;
      const args=[dst,out,src,normal,pivot,axis,weights,scale,Boolean(zero),'Math'];
      // Keep loop bindings and JS fallthrough, including a zero-trip loop.
      edits.push([test.end,test.end,'&&('+idx+'!==0||!globalThis.__threeRTGeometry?.rotate?.('+args.join(',')+'))']);
      return;
    }
  }
}
