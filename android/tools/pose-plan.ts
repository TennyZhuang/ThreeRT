// Keep the third-party module out of the runtime. These locations identify
// reviewed candidate *iterables* and a terminal comparison in one signed-off
// revision. Preserve the original expressions, callbacks and loop bodies.
import {simple} from 'acorn-walk';
import {geometryRevision} from '../runtime/geometry.ts';
import type {Edit} from '../runtime/modules.ts';

export function planPose(ast:any,digest:string,edits:Edit[]) {
  if (digest!==geometryRevision) return;
  const nodes=new Map<number,any>();
  const remember=(node:any)=>{nodes.set(node.start,node);};
  simple(ast,{ForOfStatement:remember,FunctionDeclaration:remember,
    LabeledStatement:remember,BinaryExpression:remember,CallExpression:remember});
  function get(at:number,type:string) {
    const n=nodes.get(at);
    if (n?.type!==type) throw Error('Unexpected visual candidate list at '+at);
    return n;
  }
  const push=(at:number,text:string)=>edits.push([at,at,text]);
  function start(method:number,at:number,extra='') {
    const fn=get(method,'FunctionDeclaration');
    const key=fn.params[1];
    if (key?.type!=='Identifier'||at<=fn.body.start||at>=fn.body.end) throw Error('Invalid placement binding');
    push(at,'const __trtPose=globalThis.__threeRTVisualPose?.('+key.name+extra+');');
  }
  function candidates(offset:number,name:string,extra='') {
    const list=get(offset,'ForOfStatement').right;
    push(list.start,'(__trtPose?.'+name+'??(__v=>__v))(');
    push(list.end,extra+')');
    return list;
  }
  // Keep the publisher's cache key. Only the optional selector consumes
  // the extra precision when an animation crosses a lookup boundary.
  const turn=get(1297471,'FunctionDeclaration');
  const call=get(1302283,'CallExpression');
  const value=call.arguments[1].expressions[0].callee.object;
  if (turn.id.name!==call.callee.name||value.object?.type!=='Identifier'||
      value.computed||value.property?.type!=='Identifier')throw Error('Unknown pose parameter');
  push(turn.params.at(-1).end,',__trtProgress');
  push(call.arguments.at(-1).end,','+value.object.name+'.'+value.property.name);
  start(1297471,1297610,',__trtProgress');
  candidates(1297610,'angles');
  candidates(1298341,'clearance');
  candidates(1298399,'samples');
  start(1299161,get(1299702,'LabeledStatement').start);
  const points=candidates(1299748,'points');
  if (points.type!=='Identifier')throw Error('Expected a list of points');
  candidates(1299708,'directions',','+points.name+'.length');
  const done=get(1300125,'BinaryExpression');
  if (done.operator!=='==='||done.right.value!==0||done.left.type!=='Identifier') throw Error('Unrecognized early exit');
  push(done.end,'||'+done.left.name+'<=(__trtPose?.maximum??0)');
  // The same opacity gate can query the previous blocker first. Leave the
  // publisher's filtering, style changes and label projection untouched.
  const cadence=get(1304093,'BinaryExpression');
  const condition=get(1304272,'BinaryExpression');
  const omit=get(1304231,'BinaryExpression');
  const frame=cadence.left.left, hit=condition.left.object;
  const bindings=[frame,hit.callee?.object,hit.arguments?.[0],omit.right];
  if (cadence.left.operator!=='%' || cadence.left.right.value!==12 ||
      hit.callee?.property?.name!=='intersectObjects'||omit.operator!=='!=='||
      bindings.some(n=>n?.type!=='Identifier'))throw Error('Unrecognized label visibility');
  const labels='globalThis.__threeRTLabels';
  push(cadence.start,labels+'?'+labels+'.due('+frame.name+'):');
  push(condition.start,labels+'?'+labels+'.blocked('+bindings.slice(1).map(n=>n.name).join(',')+'):');
}
