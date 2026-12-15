// Build-time-only, restricted to a reviewed digest. Record names of live
// arguments and insertion offsets. Never copy an input loop or game asset.
import { ancestor, simple } from 'acorn-walk';
import type { Edit } from '../runtime/modules.ts';
import { geometryRevision } from '../runtime/geometry.ts';

const hook='globalThis.__threeRTGeometry';
const identifier=(n:any):string=>{
  if (n?.type!=='Identifier') throw Error('Unexpected geometry binding');
  return n.name;
};
const member=(n:any)=>!n?.computed?n?.property?.name:undefined;

export function planGeometry(ast:any,sha:string,edits:Edit[]) {
  if (sha!==geometryRevision) return;
  let rotations=0,edges=0,bounds=0,captures=0,segments=0,probes=0;
  const registered:string[]=[];
  ancestor(ast,{
    AssignmentExpression(node:any,path:any[]) {
      if (member(node.left)==='raycast' && member(node.left.object)==='prototype') {
        registered.push(identifier(node.right));
      }
      // Decode only the deforming meshes. This sequence captures two
      // typed copies plus three raw attributes for the rest of the scene.
      const fields=node.right?.properties;
      if (member(node.left?.object)!=='userData' || fields?.length!==6 ||
          path.at(-2)?.type!=='SequenceExpression' ||
          !fields.slice(0,2).every((f:any)=>member(f.value?.callee)==='slice' &&
            member(f.value.callee.object)==='array') ||
          !fields.slice(2,5).every((f:any)=>member(f.value)==='array')) return;
      const geometry=identifier(node.left.object.object)+'.geometry';
      edits.push([node.start,node.start,
        `globalThis.__threeRTDecode&&globalThis.__threeRTDecode(${geometry}),`]);
      captures++;
    },
    CallExpression(call:any,path:any[]) {
      const object=call.callee?.object;
      const sum=path.at(-3);
      // This count-only loop enumerates pairs of vertex indices, tests
      // the corresponding world segment, and discards the hit records.
      // Keep the original body and let it resolve all potential contacts.
      if (member(call.callee)==='intersectObjects' && member(path.at(-2))==='length' &&
          sum?.type==='LogicalExpression' && sum.operator==='&&' && registered.length===1) {
        const loop=path.findLast(n=>n.type==='ForOfStatement');
        if (loop?.right?.type!=='Identifier' || loop.left?.declarations?.[0]?.id.type!=='ArrayPattern') return;
        const body=path[path.indexOf(loop)-1]?.body;
        if (!Array.isArray(body)) return;
        const position=body[body.indexOf(loop)-1]?.declarations?.[0]?.init;
        if (member(position)!=='position' || member(position.object)!=='attributes' ||
            member(position.object.object)!=='geometry') return;
        const pairs=identifier(loop.right),source=identifier(position.object.object.object);
        const args=[pairs,source,identifier(call.arguments[0]),identifier(object),registered[0]].join(',');
        edits.push([loop.right.start,loop.right.end,
          `${hook}&&${hook}.segments?${hook}.segments(${args}):${pairs}`]);
        probes++;
        return;
      }
      if (member(call.callee)==='intersectObjects' && member(path.at(-2))==='length' &&
          sum?.type==='AssignmentExpression' && sum.operator==='+=' && registered.length===1) {
        const loop=path.findLast(n=>n.type==='ForOfStatement');
        if (loop?.body.type!=='BlockStatement' || loop.left?.declarations?.[0]?.id.type!=='ArrayPattern' ||
            loop.right?.type!=='MemberExpression') return;
        const sources:string[]=[];
        simple(loop.body,{
          CallExpression(n:any) {
            if (member(n.callee)==='applyMatrix4' && member(n.callee.object?.callee)==='fromArray' &&
                member(n.arguments[0])==='matrixWorld') sources.push(identifier(n.arguments[0].object));
          }
        });
        if (sources.length!==2 || sources[0]!==sources[1]) return;
        // Defer the narrow phase on compatible count-only batches. For
        // mixed targets the segment filter can reject proven misses first.
        const args=[identifier(call.arguments[0]),identifier(object),registered[0]].join(',');
        edits.push([loop.start,loop.start,
          `{const __trtEnd=globalThis.__threeRTCount&&globalThis.__threeRTCount(${args});try{`]);
        edits.push([loop.right.start,loop.right.start,
          `(__trtList=>!__trtEnd&&${hook}&&${hook}.segments?${hook}.segments(__trtList,${sources[0]},${args},true):__trtList)(`]);
        edits.push([loop.right.end,loop.right.end,')']);
        edits.push([loop.end,loop.end,
          `}finally{if(__trtEnd)${identifier(sum.left)}+=__trtEnd()}}`]);
        segments++;
        return;
      }
      if (member(call.callee)!=='computeBoundingSphere' || member(object)!=='geometry' ||
          object.object?.type!=='Identifier' || call.arguments.length) return;
      // Each use is a standalone expression, including comma sequences.
      const parent=path.at(-2)?.type==='SequenceExpression'?path.at(-3):path.at(-2);
      if (parent?.type!=='ExpressionStatement') return;
      const geometry=identifier(object.object)+'.geometry';
      edits.push([call.start,call.start,`(${hook}&&${hook}.bounds(${geometry}))||`]);
      bounds++;
    },
    ForStatement(loop:any,path:any[]) {
      const body=path.at(-2)?.body;
      if (!Array.isArray(body)) return;
      const slot=body.indexOf(loop);
      const decl=body[slot-1]?.declarations;
      if (!decl || member(decl[0].init)!=='position') return;
      // Axis-angle deformation writes consecutive position/normal triples.
      // Keep both needsUpdate assignments, the original loop on fallback,
      // and a separate fallback for nonstandard geometry bounds.
      if (member(decl[1]?.init)==='normal' && decl[4]?.id.type==='ObjectPattern') {
        const args=decl[4].id.properties.map((p:any)=>identifier(p.value));
        const angle=loop.body.body?.[0]?.declarations?.[1]?.init;
        const sphere=body[slot+1]?.expression?.expressions?.at(-1);
        if (args.length!==5 || angle?.operator!=='*' || angle.left?.object?.name!==args[4] ||
            member(sphere?.callee)!=='computeBoundingSphere' || member(sphere.callee.object)!=='geometry' ||
            loop.init?.declarations?.[1]?.init?.object?.name!==args[4]) return;
        const inputs=[identifier(decl[2].id),identifier(decl[3].id),...args,identifier(angle.right)];
        edits.push([loop.start,loop.start,`if(!(${hook}&&${hook}.rotate(${inputs.join(',')})))`]);
        rotations++;
      }
      // The nested loop tests two edges of each indexed face. Keep the
      // entire inner loop including its filters, transforms and callbacks.
      if (member(decl[1]?.init)!=='index' || member(decl[2]?.init)!=='matrixWorld' ||
          loop.body.type!=='ForStatement' || loop.update?.operator!=='+=' || loop.update.right.value!==3 ||
          loop.test?.operator!=='<' || member(loop.test.right)!=='count') return;
      const boxes:string[]=[], casts:string[]=[];
      simple(loop.body,{
        CallExpression(call:any) {
          if (member(call.callee)==='containsPoint') boxes.push(identifier(call.callee.object));
          if (member(call.callee)==='intersectObjects') {
            casts.push(identifier(call.arguments[0]),identifier(call.callee.object));
          }
        }
      });
      if (boxes.length!==2 || boxes[0]!==boxes[1] || casts.length!==2 || registered.length!==1) return;
      const [position,index,matrix]=decl.map((d:any)=>identifier(d.id));
      const cursor=identifier(loop.init.declarations[0].id);
      const args=[position,index,matrix,boxes[0],...casts,registered[0]].join(',');
      edits.push([loop.start,loop.body.start,
        `for(let __trtFaces=${hook}&&${hook}.endpoints(${args}),__trtNext=0,`+
        `${cursor}=__trtFaces?__trtFaces[0]:0;${cursor}<${index}.count;`+
        `${cursor}=__trtFaces?__trtFaces[++__trtNext]:${cursor}+3)`]);
      edges++;
    }
  });
  if (rotations!==1 || edges!==1 || bounds!==3 || captures!==1 || segments!==1 || probes!==1) {
    throw Error('Unexpected geometry plan for pinned module');
  }
}
