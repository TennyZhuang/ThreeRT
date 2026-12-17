// The library is a test oracle only. Compare the actual public constructor
// against JSC/FFI using independently generated geometry, not catalog data.
import {MeshBVH, CENTER} from 'three-mesh-bvh';
import {BufferGeometry, BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute} from 'three';
import {geometryKernels} from '../../runtime/geometry.ts';
const native=(globalThis as any).__native.mesh;
const api=geometryKernels(native)!;
function check(ok:unknown,reason:string):asserts ok{if(!ok)throw Error(reason);}
function equal(a:ArrayBuffer,b:ArrayBuffer,name:string){
  const x=new Uint32Array(a),y=new Uint32Array(b);
  check(x.length===y.length,name+' size '+x.length+' expected '+y.length);
  for(let i=0;i<x.length;i++)if(x[i]!==y[i])throw Error(name+' at '+i+': '+x[i]+' expected '+y[i]);
}

let seed=177442;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>8;};
for(const Type of [Float32Array,Int16Array,Uint16Array,Int8Array]){
  for(const count of [1,12,601,1139]){
    const N=3*count,step=5,values=new Type(step*N+2);
    for(let i=0;i<N*step;i++)values[i]=count===12?42:(random()-0x800000)/(Type===Float32Array?1e5:5);
    const g=new BufferGeometry();
    const attr=new InterleavedBufferAttribute(new InterleavedBuffer(values.subarray(2),step),3,1,Type!==Float32Array);
    g.setAttribute('position',attr);
    const Index=count%2?Uint16Array:Uint32Array;
    const indices=new Index(N);
    for(let i=0;i<N;i++)indices[i]=i;
    g.setIndex(new BufferAttribute(indices,1));
    const original=new Index(indices);
    const options={strategy:CENTER,maxDepth:40,targetLeafSize:count%2?5:2};
    const tree=new MeshBVH(g,options) as any;
    const expected=new Index(indices);
    const root=tree._roots[0];
    indices.set(original);
    const bounds=Object.assign(new Float32Array(count*6),{offset:0});
    const oracle=Object.assign(new Float32Array(bounds.length),{offset:0});
    tree.computePrimitiveBounds(0,count,oracle);
    check(api.triangleBounds(tree,0,count,bounds),'missed primitive bounds');
    equal(bounds.buffer,oracle.buffer,'triangle bounds '+Type.name);
    const accelerated=api.centerTree(tree,bounds,0,count,options);
    check(accelerated,'missed tree');
    equal(accelerated,root,'tree '+Type.name);
    check(indices.every((v,i)=>v===expected[i]),'partition indices');
    check(!api.centerTree(tree,bounds,0,count,{...options,onProgress:()=>{}}),'progress handler');
    check(!api.centerTree(tree,bounds,0,count,{...options,strategy:2}),'different split strategy');
    check(!api.centerTree(tree,bounds,0,count,{...options,useSharedArrayBuffer:true}),'shared buffer');
    check(!api.triangleBounds(tree,1,count,bounds),'bounds range');
    if(count>600){
      const old=new Float32Array(bounds);
      check(!api.centerTree(tree,bounds,0,count,{...options,maxDepth:1}),'depth warning');
      check(indices.every((v,i)=>v===expected[i]),'declined partition changed indices');
      equal(bounds.buffer,old.buffer,'declined partition changed bounds');
    }
  }
}
