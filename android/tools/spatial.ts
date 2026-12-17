// Loop versioning for indexed triangle queries. Recognize only a pure
// position-load prefix followed by "none of these vertices in box > continue".
// The query body, scratch writes and hit order stay in JavaScript. Batches
// require the manifest's read-only contract and ordinary Three accessors.
import { simple } from 'acorn-walk';
import type { Edit } from '../runtime/modules.ts';

const id=(n:any):string|undefined=>n?.type==='Identifier'?n.name:undefined;
const prop=(n:any,key:string)=>n?.type==='MemberExpression'&&!n.computed&&!n.optional&&id(n.property)===key;
const call=(n:any,key:string,arity:number)=>n?.type==='CallExpression'&&!n.optional&&
  n.arguments.length===arity&&prop(n.callee,key)?n.callee.object:undefined;
const flatten=(n:any):any[]=>n?.type==='SequenceExpression'?n.expressions:[n];

function induction(loop:any,step:number){
  if(loop.type!=='ForStatement'||loop.init?.kind!=='let'||loop.init.declarations.length!==1)return;
  const d=loop.init.declarations[0],v=id(d.id),u=loop.update,t=loop.test;
  if(!v||d.init?.value!==0||t?.operator!=='<'||id(t.left)!==v)return;
  if(u?.operator==='+='&&id(u.left)===v&&u.right.value===step||
     step===1&&u?.operator==='++'&&id(u.argument)===v)return v;
}

// Evaluate only affine offsets within one indexed triangle. Checking each
// induction value handles both (i + j) + 1 and i + (1 + j) without guessing
// the edge mask from the syntax. A face index must occur exactly once.
function offsets(expr:any,face:string,corner:string|undefined,trips:number){
  let faces=0;
  function read(n:any,j:number):number|undefined{
    if(id(n)===face){faces++;return 0;}
    if(corner&&id(n)===corner)return j;
    if(n?.type==='Literal'&&Number.isInteger(n.value)&&n.value>=0&&n.value<=2)return n.value;
    if(n?.type!=='BinaryExpression'||n.operator!=='+')return;
    const a=read(n.left,j),b=read(n.right,j);
    if(a!==undefined&&b!==undefined)return a+b;
  }
  const result:number[]=[];
  for(let j=0;j<trips;j++){
    faces=0;
    const offset=read(expr,j);
    if(faces!==1||offset===undefined||offset>2)return;
    result.push(offset);
  }
  return result;
}

function edges(loads:number[][]) {
  if(loads.length!==2)return 0;
  let mask=0;
  for(let i=0;i<loads[0].length;i++){
    const a=loads[0][i],b=loads[1][i];
    if(a===b)return 0;
    mask|=1<<(a+b===2?2:Math.min(a,b));
  }
  return mask;
}

// Recognize a conjunction of negated tests. A positive guard, OR, other
// calls in the prefix and tests on stale vectors must never be hoisted.
function rejected(test:any,points:string[]):string|undefined{
  if(test?.operator==='&&'){
    const left=rejected(test.left,points);
    return left&&left===rejected(test.right,points)?left:undefined;
  }
  const inside=test?.operator==='!'&&test.argument;
  const box=id(call(inside,'containsPoint',1));
  if(box&&points.includes(id(inside.arguments[0])!))return box;
}

// A count-only, finite ray along an indexed edge can additionally use
// the target BVH. Prove the direction, length, range and observable uses
// from the expression tree. A miss must have no effect on the accumulator.
function segmentQuery(tail:any[],points:string[],inputs:string[]) {
  if(points.length!==2||tail[0]?.type!=='VariableDeclaration'||tail[0].declarations.length!==1)return;
  const [a,b]=points;
  const d=tail[0].declarations[0],distance=id(d.id),origin=id(call(d.init,'distanceTo',1));
  if(!distance||inputs.includes(distance)||!origin||!points.includes(origin)||
     id(d.init.arguments[0])!==(origin===a?b:a))return;
  const rest=tail.slice(1);
  let guard,ops:any[]=[];
  // Both a continue and a short-circuited rejection have the same CFG.
  if(rest[0]?.type==='IfStatement'&&rest[0].consequent?.type==='ContinueStatement'&&
     !rest[0].consequent.label&&!rest[0].alternate)guard=rest.shift().test;
  for(const stmt of rest){
    if(stmt.type==='ExpressionStatement')ops.push(...flatten(stmt.expression));
    else if(stmt.type==='IfStatement'&&!stmt.alternate&&stmt.consequent.type==='ExpressionStatement')
      ops.push({operator:'&&',left:stmt.test,right:stmt.consequent.expression});
    else return;
  }
  if(!guard&&ops.length===1&&ops[0].operator==='||'){
    guard=ops[0].left;
    ops=flatten(ops[0].right);
  }
  if(ops.length!==3||guard&&(guard.operator!=='<'||id(guard.left)!==distance||guard.right.type!=='Literal'||
      !Number.isFinite(guard.right.value)||guard.right.value<=0))return;
  const set=ops.find(n=>call(n,'set',2)),far=ops.find(n=>n.operator==='='&&prop(n.left,'far'));
  const caster=id(call(set,'set',2));
  if(!caster||!far||id(far.left.object)!==caster||id(far.right)!==distance||
      ![set,far].includes(ops[0])||![set,far].includes(ops[1]))return;
  const [start,direction]=set.arguments;
  const diff=call(direction,'divideScalar',1)??call(direction,'normalize',0);
  if(!diff||direction.arguments.length&&id(direction.arguments[0])!==distance)return;
  const from=id(start),to=id(call(diff,'sub',1));
  if(!from||!to||!points.includes(from)||!points.includes(to)||to===from||id(diff.arguments[0])!==from)return;
  const result=ops[2];
  const count=result.operator==='+='?result.right:result.operator==='&&'?result.left:null;
  const accumulator=result.operator==='+='?id(result.left):result.right?.operator==='++'?id(result.right.argument):undefined;
  if(!accumulator||!prop(count,'length')||id(call(count.object,'intersectObjects',2))!==caster)return;
  const [list,recursive]=count.object.arguments,targets=id(list);
  if(!targets||!(recursive.value===false||recursive.operator==='!'&&recursive.argument?.value===1))return;
  const all=[...inputs,distance,caster,targets,accumulator];
  if(new Set(all).size!==all.length)return;
  return {list,args:[targets,caster,String(guard?.right.value??0)],
    increment:result.operator==='&&'?accumulator:undefined,from:from===a?0:1};
}

// Require a function-local numeric counter. The aggregate path is not
// allowed to change the timing of observable writes to outer bindings.
function localCount(path:any[],variable:string){
  for(const node of path.slice(0,-1).reverse()){
    if(node.type==='BlockStatement'){
      for(const stmt of node.body){
        if(stmt.type!=='VariableDeclaration')continue;
        for(const d of stmt.declarations){
          if(id(d.id)===variable)return stmt.kind==='let'&&stmt.end<path.at(-1).start&&d.init?.value===0;
        }
      }
    }else if(node.type==='ForStatement'&&node.init?.declarations?.some((d:any)=>id(d.id)===variable)||
      node.type==='ForOfStatement'&&node.left?.declarations?.some((d:any)=>id(d.id)===variable)||
      node.type.includes('Function')||node.type==='CatchClause')break;
  }
  return false;
}

// Directed edges must occur exactly once. A reversed winding determines
// which end is the origin of a front-side or back-side ray.
function reversals(reads:number[][],from:number){
  let seen=0,reverse=0;
  for(let i=0;i<reads[0].length;i++){
    const a=reads[from][i],b=reads[1-from][i];
    const forward=(a+1)%3===b,bit=1<<(forward?a:b);
    if(seen&bit)return;
    seen|=bit;
    if(!forward)reverse|=bit;
  }
  return reverse;
}

export function planSpatialQuery(loop:any,edits:Edit[],source:string,path:any[]=[]) {
  const face=induction(loop,3);
  if(!face||!prop(loop.test.right,'count'))return;
  const index=id(loop.test.right.object);
  if(!index||index===face)return;
  const child=loop.body.type==='BlockStatement'&&loop.body.body.length===1?loop.body.body[0]:loop.body;
  const nested=child.type==='ForStatement';
  const corner=nested?induction(child,1):undefined;
  const trips=nested?child.test?.right?.value:1;
  if(nested&&(!corner||corner===face||corner===index||![1,2,3].includes(trips)))return;
  const body=(nested?child:loop).body.body;
  if(!Array.isArray(body))return;
  const loads:any[]=[];
  let guard,tail:any[]=[];
  for(const stmt of body){
    if(stmt.type==='ExpressionStatement')loads.push(...flatten(stmt.expression));
    else if(stmt.type==='IfStatement'&&!stmt.alternate){
      const skip=stmt.consequent.type==='BlockStatement'&&stmt.consequent.body.length===1?
        stmt.consequent.body[0]:stmt.consequent;
      if(skip.type!=='ContinueStatement'||skip.label)return;
      const tests=flatten(stmt.test);
      guard=tests.at(-1);
      tail=body.slice(body.indexOf(stmt)+1);
      loads.push(...tests.slice(0,-1));
      break;
    }else return;
  }
  if(!guard||!loads.length||loads.length>3)return;
  let position:string|undefined,matrix:string|undefined;
  const points:string[]=[];
  const reads:number[][]=[];
  for(const load of loads){
    const read=call(load,'applyMatrix4',1);
    const out=id(call(read,'fromBufferAttribute',2));
    if(!out||points.includes(out))return;
    const [attribute,lookup]=read.arguments;
    if(id(call(lookup,'getX',1))!==index)return;
    const selected=offsets(lookup.arguments[0],face,corner,trips);
    if(!selected)return;
    reads.push(selected);
    const p=id(attribute),m=id(load.arguments[0]);
    if(!p||!m||position&&position!==p||matrix&&matrix!==m)return;
    points.push(out);
    position=p;
    matrix=m;
  }
  const box=rejected(guard,points);
  if(!box||!position||!matrix)return;
  const inputs=[position,index,matrix,box,...points];
  if(new Set(inputs).size!==inputs.length||inputs.includes(face)||corner&&inputs.includes(corner))return;
  const edgeMask=edges(reads);
  const segment=edgeMask&&guard.operator==='&&'&&guard.left?.operator==='!'&&guard.right?.operator==='!'&&
    id(guard.left.argument?.arguments?.[0])!==id(guard.right.argument?.arguments?.[0])?
    segmentQuery(tail,points,[...inputs,face,...(corner?[corner]:[])]):undefined;
  // Never skip across an arbitrary callback, assignment to the inputs, or
  // a shadowed binding. A plain point counter needs only the box broad phase.
  const counter=tail.length===1&&tail[0].type==='ExpressionStatement'?tail[0].expression:null;
  if(!segment&&!(counter?.operator==='++'&&id(counter.argument)&&
      ![...inputs,face,corner].includes(id(counter.argument))))return;
  const method=segment&&segment.args[2]!=='0'?'segmentFaces':'boxFaces';
  let credit='';
  if(segment&&method==='segmentFaces'){
    inputs.push(...segment.args,String(edgeMask));
    const count=segment.increment,reverse=reversals(reads,segment.from);
    if(count&&reverse!==undefined&&localCount(path,count)){
      inputs.push(String(reverse),count);
      credit=count;
    }
  }
  const list='__trtFaces'+loop.start,cursor=list+'At';
  if(source.includes(list))return;
  const at=loop.init.end,start=loop.test.start;
  const add=credit?','+list+'Hit='+list+'?.counted&&('+credit+'+='+list+'.counted)':'';
  edits.push([at,at,','+list+'='+index+'.count>0&&globalThis.__threeRTGeometry?.'+method+'?.('+inputs.join(',')+'),'+cursor+'=0'+add]);
  edits.push([start,start,list+'?'+cursor+'<'+list+'.length&&('+face+'='+list+'['+cursor+'++],true):']);
}

// The same finite-ray consumer works for a list of endpoint pairs.
// Both local vertex indices and literal xyz coordinates can be batched.
export function planSegmentList(loop:any,edits:Edit[],source:string){
  const binding=loop.left?.declarations?.[0]?.id,body=loop.body?.body;
  if(loop.await||!['let','const'].includes(loop.left.kind)||binding?.type!=='ArrayPattern'||binding.elements.length!==2||
      !Array.isArray(body)||!binding.elements.every(id))return;
  const points:string[]=[],loads:any[]=[];
  let i=0;
  while(body[i]?.type==='ExpressionStatement')loads.push(...flatten(body[i++].expression));
  if(loads.length!==2)return;
  let matrixSource:string|undefined,position:string|undefined;
  for(const [j,load] of loads.entries()){
    const read=call(load,'applyMatrix4',1);
    const attr=call(read,'fromBufferAttribute',2),point=id(attr??call(read,'fromArray',1));
    if(!point||id(read.arguments.at(-1))!==id(binding.elements[j]))return;
    const matrix=load.arguments[0],source=id(matrix.object);
    const pos=attr?id(read.arguments[0]):'null';
    if(!prop(matrix,'matrixWorld')||!source||!pos||j&&(matrixSource!==source||position!==pos))return;
    points.push(point);
    matrixSource=source;
    position=pos;
  }
  const inputs=[matrixSource!,position!,...points,...binding.elements.map(id)];
  const segment=segmentQuery(body.slice(i),points,inputs);
  if(!segment)return;
  const arg='__trtEdges'+loop.start;
  const extra=[matrixSource,position,...points,...segment.args];
  if(extra.includes(arg)||source.includes(arg))return;
  // Moving destructuring inside the loop must not change a temporal
  // dead zone in the iterable expression. Only plain bindings qualify.
  const names=binding.elements.map(id);
  let shadowed=false;
  simple(loop.right,{Identifier(n:any){if(names.includes(n.name))shadowed=true;}});
  if(shadowed||names.some((n:string)=>extra.includes(n)))return;
  const item=arg+'Pair';
  edits.push([binding.start,binding.end,' '+item+' ']);
  edits.push([loop.body.start+1,loop.body.start+1,loop.left.kind+' ['+names.join(',')+']='+item+';']);
  edits.push([segment.list.start,segment.list.end,'(globalThis.__threeRTGeometry?.segmentTargets?.('+item+')??'+segment.list.name+')']);
  // Evaluate the iterable exactly once, and don't touch any loop-body
  // bindings for an empty, custom or short iterator.
  const test='globalThis.Array.isArray('+arg+')&&'+arg+'.length>=4';
  edits.push([loop.right.start,loop.right.start,'(('+arg+')=>'+test+'?globalThis.__threeRTGeometry?.filterSegments?.('+arg+','+extra.join(',')+')??'+arg+':'+arg+')(']);
  edits.push([loop.right.end,loop.right.end,')']);
}
