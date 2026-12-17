// Recognize the public, relative-offset three-mesh-bvh tree format. Match
// the library's ABI, independent of import paths, symbol names or any scene.
// The caller also requires the manifest's standard query semantics.
import {ancestor} from 'acorn-walk';
import type {Edit} from '../runtime/modules.ts';

function args(fn:any,n:number):string[]|undefined{
  if(!fn||fn.async||fn.generator||!Array.isArray(fn.params)||fn.params.length!==n||!fn.params.every((a:any)=>a.type==='Identifier'))return;
  if(fn.params.some((a:any)=>a.name==='globalThis'))return;
  return fn.params.map((a:any)=>a.name);
}

export function planTriangleBounds(cls:any,edits:Edit[]){
  const methods=new Map<string,any>(cls.body.body.map((n:any)=>[n.key?.name,n]));
  const method=methods.get('computePrimitiveBounds');
  if(!method||method.static||method.computed||method.kind!=='method'||!methods.has('raycastObject3D')||!methods.has('refit'))return;
  const params=args(method.value,3);
  if(!params)return;
  const body=method.value.body;
  const fields=new Set<string>();
  let loops=0,writes=0,abs=false,other=false,readers=0;
  const locals=new Set<string>();
  ancestor(body,{
    ForStatement(){loops++;},
    VariableDeclarator(n:any){if(n.id.type==='Identifier')locals.add(n.id.name);},
    NewExpression(n:any,path:any[]){
      if(n.callee.name!=='Error'||path.at(-2)?.type!=='ThrowStatement')other=true;
    },
    UpdateExpression(n:any){if(!locals.has(n.argument.name)||n.operator!=='++')other=true;},
    Function(){other=true;},
    MemberExpression(n:any){if(!n.computed)fields.add(n.property.name);},
    CallExpression(n:any,path:any[]){
      const call=n.callee;
      if(call.name==='Error'&&path.at(-2)?.type==='ThrowStatement')return;
      if(call.object?.name==='Math'&&call.property?.name==='abs')abs=true;
      else if(call.computed&&call.property?.type==='MemberExpression'&&n.arguments.length===1)readers++;
      else other=true;
    },
    AssignmentExpression(n:any){
      if(n.left.type!=='MemberExpression'){
        if(!locals.has(n.left.name))other=true;
        return;
      }
      if(n.left.object?.name!==params[2]||!n.left.computed||n.operator!=='=')other=true;
      else writes++;
    }
  });
  if(other||loops!==2||writes!==2||readers!==3||!abs||body.body.at(-1)?.argument?.name!==params[2]||
    !['geometry','attributes','position','index','normalized','_indirectBuffer','offset',
      'isInterleavedBufferAttribute','stride'].every(p=>fields.has(p)))return;
  const at=body.start+1;
  edits.push([at,at,'if(globalThis.__threeRTGeometry?.triangleBounds?.(this,'+params.join(',')+'))return '+params[2]+';']);
}

export function planCenterTree(fn:any,edits:Edit[]){
  const params=args(fn,6);
  if(!params||params.includes('__trtTree'))return;
  const pattern=fn.body.body[0]?.declarations?.[0];
  if(pattern?.id?.type!=='ObjectPattern'||pattern.init?.name!==params[4])return;
  const keys=new Set(pattern.id.properties.map((p:any)=>p.key?.name));
  if(!['strategy','targetLeafSize','maxDepth','_strictLeafSize','useSharedArrayBuffer','onProgress','verbose'].every(k=>keys.has(k)))return;
  // Verify the packed tree ABI. A subtraction elsewhere in the function
  // is not evidence for relative children. Track the node counter, its
  // pre-increment value, the uint32 view and the precise destination slot.
  const fields=new Set<string>(),views=new Map<string,string>();
  const offsets=new Map<string,any>(),increments=new Map<string,string>();
  const stores:any[]=[],calls=new Map<number,number>();
  let unknown=false,allocations=0,children=0,updates=0;
  ancestor(fn.body,{
    MemberExpression(n:any){
      if(n.object?.name===params[0]&&!n.computed)fields.add(n.property.name);
    },
    FunctionDeclaration(n:any){if(n.params.length===3)children++;},
    VariableDeclarator(n:any){
      const init=n.init;
      if(init?.type==='NewExpression'&&init.arguments.length===1&&init.callee.type==='Identifier')
        views.set(init.callee.name,n.id.name);
      if(init?.operator==='++'&&!init.prefix&&init.argument.type==='Identifier')
        increments.set(n.id.name,init.argument.name);
      if(init?.operator==='-'&&init.left.type==='Identifier'&&init.right.type==='Identifier')
        offsets.set(n.id.name,init);
    },
    UpdateExpression(){updates++;},
    AssignmentExpression(n:any){
      if(n.left.type==='MemberExpression') {
        if(n.operator!=='=')unknown=true;
        if(n.left.computed)stores.push(n);
        else if(n.left.property.name!=='axis')unknown=true;
      }
    },
    NewExpression(n:any,path:any[]){
      if(n.callee.name==='Error'&&path.at(-2)?.type==='ThrowStatement')return;
      if(n.arguments.length!==1)unknown=true;
      allocations++;
    },
    CallExpression(n:any,path:any[]){
      const c=n.callee;
      if(c.name==='Error'&&path.at(-2)?.type==='ThrowStatement')return;
      if(c.type==='Identifier'){
        const arity=n.arguments.length;
        calls.set(arity,(calls.get(arity)??0)+1);
      }else if(c.computed||!['ceil','floor','max','warn','set','slice'].includes(c.property?.name))unknown=true;
    },
  });
  if(unknown||allocations!==4||updates!==1||children!==2||stores.length!==5||
     calls.size!==4||calls.get(1)!==3||calls.get(3)!==5||calls.get(5)!==3||calls.get(6)!==2||
     !fields.has('primitiveBuffer')||!fields.has('primitiveBufferStride')||
     !['Uint32Array','Float32Array','Uint16Array'].every(k=>views.has(k)))return;
  const slot=(n:any,type:string,lane:number)=>n.left.object.name===views.get(type)&&
    n.left.property.operator==='+'&&n.left.property.right.value===lane;
  const words=stores.filter(n=>slot(n,'Uint32Array',6));
  const axis=stores.find(n=>slot(n,'Uint32Array',7)&&n.right.property?.name==='axis');
  if(!axis||words.length!==2||![14,15].every(k=>stores.some(n=>slot(n,'Uint16Array',k))))return;
  if(!words.some(n=>{
    const delta=offsets.get(n.right.name)??n.right;
    return n.left.property.left.name===axis.left.property.left.name&&delta.operator==='-'&&
      delta.left.type==='Identifier'&&increments.get(delta.right.name)===delta.left.name;
  }))return;
  const at=fn.body.start+1;
  edits.push([at,at,'{const __trtTree=globalThis.__threeRTGeometry?.centerTree?.('+params.slice(0,5).join(',')+');if(__trtTree)return __trtTree;}']);
}
