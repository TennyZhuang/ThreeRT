// Exercise the same JSC/native bridge as the catalog, using synthetic data.
import {Box3, BoxGeometry, BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, PlaneGeometry, Raycaster, Vector3} from 'three';
import {bakeStatic,geometryKernels,geometryStats,vertexNormals} from '../../runtime/geometry.ts';

function check(value:unknown,message:string):asserts value {
  if (!value) throw Error(message);
}
const native=(globalThis as any).__native.mesh;
const api=geometryKernels(native);
check(api,'geometry bridge');
check(!geometryKernels({}),'older library');

// Compare against the original implementation in this JSC realm. Round after
// every accumulation, normalize only once, and retain an existing attribute.
for (const ArrayType of [Float32Array, Int16Array, Uint16Array, Int8Array, Uint8Array]) {
  const stride=5, vertices=183;
  const data=new ArrayType(vertices*stride+3).subarray(3);
  for (let i=0;i<data.length;i++) data[i]=Math.sin(i*.7)*32768;
  data[1]=-32768;
  const p=new InterleavedBufferAttribute(new InterleavedBuffer(data,stride),3,1,ArrayType!==Float32Array);
  for (const Index of [null,Uint16Array,Uint32Array]) {
    const g=new BufferGeometry().setAttribute('position',p);
    if (Index) {
      const indices = new Index(810);
      for (let i=0;i<indices.length;i++) indices[i]=((i*17)^i)%vertices;
      g.setIndex(new BufferAttribute(indices,1));
    }
    for (let run=0;run<2;run++) {
      g.computeVertexNormals();
      const n=g.attributes.normal,expected=n.array.slice(),version=n.version;
      if (!run) g.deleteAttribute('normal');
      else n.array.fill(-2);
      check(vertexNormals(native,g,BufferAttribute),'normal computation fell back');
      const output=g.attributes.normal;
      check(!run ? output.version===1 : output===n && output.version===version+1, 'normal update identity');
      check(output.array.every((v:number,j:number)=>Object.is(v,expected[j])),'normal mismatch '+ArrayType.name);
    }
    g.normalizeNormals=()=>{};
    check(!vertexNormals(native,g,BufferAttribute),'custom normalization');
  }
}
const invalidPositions=new Float32Array(256*3);
check(!native.vertexNormals(invalidPositions,new Uint16Array([256,1,2]),3,0,0),'invalid index');
check(!native.vertexNormals(invalidPositions,null,3,1,0),'invalid position stride');

const geo=new PlaneGeometry(8,9,22,21);
const positions=geo.attributes.position as BufferAttribute;
const indices=geo.index!;
for (let i=0;i<positions.count;i++) positions.setZ(i,Math.sin(i)*.5);
geo.computeBoundingSphere();
const sphere=geo.boundingSphere!;
for (let i=0;i<6;i++) {
  positions.array[i*3]=8.23456789-i*3;
  check(api.bounds(geo),'packed bounds');
  const actual=[...sphere.center.toArray(),sphere.radius];
  geo.computeBoundingSphere();
  check(sphere===geo.boundingSphere && [...sphere.center.toArray(),sphere.radius].every((v,j)=>Object.is(v,actual[j])),
    'bounds identity or component mismatch');
}
const z=new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array([-0,0,0,-0,-0,0]),3));
z.computeBoundingSphere();
check(api.bounds(z)&&Object.is(z.boundingSphere!.center.x,-0)&&Object.is(z.boundingSphere!.center.y,0),'signed zero');
geo.morphAttributes.position=[positions];
check(!api.bounds(geo),'morph');
delete geo.morphAttributes.position;

const m=new Matrix4().makeRotationY(-.79).multiply(new Matrix4().makeScale(-1.2,2.1,0.8)).setPosition(3,4,5);
for (const ids of [indices,new BufferAttribute(Uint32Array.from(indices.array),1)]) {
  for (const radius of [0,.18,2,17]) {
    const v=new Vector3();
    const box=new Box3().setFromCenterAndSize(v.fromBufferAttribute(positions,6).applyMatrix4(m),
      new Vector3(radius,radius,radius));
    const actual=api.endpoints(positions,ids,m,box);
    const expected=[];
    for (let i=0;i<ids.count;i+=3) {
      if (i===ids.count-3||[0,1,2].some(j=>box.containsPoint(v.fromBufferAttribute(positions,ids.getX(i+j)).applyMatrix4(m)))) {
        expected.push(i);
      }
    }
    check(actual instanceof Uint32Array && actual.join()===expected.join(),'edge candidate order');
    positions.setZ(6,-positions.getZ(6));
  }
}
const box=new Box3(new Vector3(-3,-2,-1),new Vector3(1,2,3));
indices.setX(2,65535);
check(!api.endpoints(positions,indices,m,box),'out-of-range index');
indices.setX(2,0);
indices.getX=indices.getX.bind(indices);
check(!api.endpoints(positions,indices,m,box),'custom index accessor');
positions.getZ=positions.getZ.bind(positions);
check(!api.bounds(geo),'custom position accessor');
check(!native.sphere(new Float32Array(4))&&!native.sphere(new Float32Array([0,NaN,0])),'invalid bounds');
check(!native.endpointFaces(positions.array,indices.array,new Float64Array(21)),'short box');

// Keep every real intersection, plus the last ray and scratch endpoint
// updates. A long, rotated box has a deliberately loose world-space box.
const field=new PlaneGeometry(12,12,25,25);
const point=field.attributes.position;
const index=field.index!;
const target=new Mesh(new BoxGeometry(.25,8,.6));
target.rotation.z=.78;
target.updateMatrixWorld();
target.geometry.computeBoundingSphere();
target.geometry.computeBoundingBox();
const worldBox=new Box3().setFromObject(target).expandByScalar(.002);
const ray=new Raycaster();
const world=new Matrix4();
const choose=()=>api!.endpoints(point,index,world,worldBox,[target],ray,Mesh.prototype.raycast);
const wide=api.endpoints(point,index,world,worldBox);
const narrow=choose();
check(narrow.length<wide.length/2,'oriented guard did not narrow');
const replay=new Set<number>(narrow);
let last=-1,confirmed=0;
for (let i=0;i<index.count;i+=3) {
  for (const k of [i,i+1]) {
    const a=new Vector3().fromBufferAttribute(point,index.getX(k));
    const b=new Vector3().fromBufferAttribute(point,index.getX(k+1));
    if (!worldBox.containsPoint(a)&&!worldBox.containsPoint(b)) continue;
    last=i;
    ray.far=b.distanceTo(a);
    ray.set(a,b.sub(a).divideScalar(ray.far));
    if (ray.intersectObjects([target],false).length) {
      confirmed++;
      check(replay.has(i),'oriented box removed a hit');
    }
  }
}
check(confirmed>0&&replay.has(last)&&narrow[narrow.length-1]===index.count-3,'missing final scratch state');
check(geometryStats()?.probes===1,'indexed endpoint query was bypassed');
target.raycast=target.raycast.bind(target);
check(choose().join()===wide.join(),'custom raycast');
delete (target as any).raycast;
target.geometry.boundingBox!.makeEmpty();
check(choose().join()===wide.join(),'stale local box');
target.geometry.computeBoundingBox();
ray.near=.01;
check(choose().join()===wide.join(),'changed ray range');
ray.near=0;
target.scale.y=0;
target.updateMatrixWorld();
check(choose().join()===wide.join(),'singular target');

// Sparse segment tests against a reflected, moving target. Include a
// final zero-length edge after a miss to check both guest scratch writes.
const mesh=new PlaneGeometry(2,2,10,10);
const deltas=new Float32Array(mesh.attributes.position.count*3);
for (let i=2;i<deltas.length;i+=3) deltas[i]=.75;
mesh.morphTargetsRelative=true;
mesh.morphAttributes.position=[new BufferAttribute(deltas,3)];
const moving=new Mesh(mesh);
moving.scale.x=-1;
moving.updateMatrixWorld();
const lineCoords:number[]=[],pairs:number[][]=[];
for (let i=0;i<42;i++) {
  const x=i%2?i/21-1:10;
  lineCoords.push(x,0,.5,x,0,-1);
  pairs.push([2*i,2*i+1]);
}
pairs.push([0,1],[0,0]);
const samples=new Mesh(new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(lineCoords),3)));
const cast=()=>api!.segments!(pairs,samples,[moving],ray,Mesh.prototype.raycast);
const exact=()=>{
  const out=cast();
  check(out!==pairs && out.length<pairs.length && out.at(-2)===pairs.at(-2) && out.at(-1)===pairs.at(-1),
    'segment traversal or scratch order');
  let hits=0;
  for (const pair of pairs) {
    const a=new Vector3().fromArray(lineCoords,3*pair[0]),b=new Vector3().fromArray(lineCoords,3*pair[1]);
    ray.far=b.distanceTo(a);
    if (!ray.far) continue;
    ray.set(a,b.sub(a).divideScalar(ray.far));
    if (ray.intersectObject(moving,false).length) {
      check(out.includes(pair),'segment removed a hit');
      hits++;
    }
  }
  return hits;
};
check(exact()>0,'expected static contact');
const coords=pairs.slice(0,-1).map(pair=>pair.map(i=>lineCoords.slice(i*3,i*3+3)));
const direct=(list:number[][][],targets:Mesh[]=[moving])=>
  api!.segments!(list,samples,targets,ray,Mesh.prototype.raycast,true);
const hits=direct(coords);
check(hits!==coords && hits.length<coords.length && hits.at(-1)===coords.at(-1),'coordinate filter');
const degenerate=[...coords,[coords[0][0],coords[0][0]]];
check(direct(degenerate)===degenerate,'zero-length segment must replay the direct source loop');
moving.morphTargetInfluences![0]=1;
check(exact()===0 && cast().length===2,'missed morph');
const shared=new Mesh(mesh);
shared.morphTargetInfluences![0]=.25;
check(direct(coords,[moving,shared])===coords,'different poses in one packet');
// Rotated, reflected, normalized integer input uses the same position
// semantics as Vector3.fromBufferAttribute, even on interleaved streams.
for (const Ctor of [Int16Array,Uint16Array]) {
  const values=new Ctor(5*64);
  const pos=new InterleavedBufferAttribute(new InterleavedBuffer(values,5),3,1,true);
  const indices:number[][]=[];
  const object=new Mesh(new BufferGeometry().setAttribute('position',pos));
  for(let i=0;i<32;i++){
    const x=i%2?.5:.99;
    pos.setXYZ(2*i,x,.5,0);pos.setXYZ(2*i+1,x,.5,1);
    indices.push([2*i,2*i+1]);
  }
  object.scale.set(-6,1,3);
  object.position.set(3,-.5,-1);
  object.rotation.z=.1;
  object.updateMatrixWorld();
  const compare=()=>api!.segments!(indices,object,[moving],ray,Mesh.prototype.raycast);
  const kept=compare();
  check(kept!==indices&&kept.length>=16&&kept.length<32,'interleaved normalized probes');
  for(let i=0;i<indices.length;i++)if(i%2)check(kept.includes(indices[i]),'lost reflected crossing');
  object.position.set(80,-.5,-1);object.updateMatrixWorld();
  check(compare().length===1,'disjoint packet replays only the final scratch writes');
  for(const bad of [-1, 1.5, 2**32, 64, NaN, {valueOf(){throw Error('unexpected coercion');}}]){
    indices[0][0]=bad as number;
    check(compare()===indices,'invalid segment index replays guest');
  }
  indices[0][0]=0;
  (indices[0] as any)[Symbol.iterator]=()=>{throw Error('unexpected iteration');};
  check(compare()===indices,'custom pair iterator replays guest');
}
const builds=native.stats().builds;
const contacts=direct(coords,[shared]);
check(contacts.length>1 && native.stats().builds===builds,'moving segment query rebuilt its tree');
deltas.fill(0); // No version bump. A stale snapshot would still discard all real contacts.
check(exact()>0,'unversioned morph');
// An explicitly versioned stream avoids repeatedly comparing the same
// vertices and topology. A version change or replacement is still visible.
{
  let comparisons=0;
  const checked=geometryKernels({...native,matches(...args:any[]){comparisons++;return native.matches(...args);}},true)!;
  const probe=()=>checked.segments!(pairs,samples,[moving],ray,Mesh.prototype.raycast);
  check(probe().length>2 && probe().length>2 && !comparisons,'versioned query reuse');
  const morph=mesh.morphAttributes.position![0];
  for(let i=2;i<deltas.length;i+=3)deltas[i]=.75;
  morph.needsUpdate=true;
  check(probe().length===2 && comparisons===1,'versioned morph change');
  mesh.morphAttributes.position![0]=new BufferAttribute(new Float32Array(deltas.length),3);
  check(probe().length>2,'morph replacement');
  const p=mesh.attributes.position;
  const original=new Float32Array(p.array);
  for(let i=0;i<p.count;i++)p.setX(i,p.getX(i)+100);
  p.needsUpdate=true;
  check(probe().length===2,'versioned position change');
  p.array.set(original); p.needsUpdate=true;
  check(probe().length>2,'restored positions');
  const index=mesh.index!;
  const indices=index.array.slice();
  index.array.fill(0); index.needsUpdate=true;
  check(probe().length===2,'edited index array');
  index.array.set(indices); index.needsUpdate=true;
  check(probe().length>2,'restored index array');
  checked.dispose?.();
  mesh.morphAttributes.position![0]=morph;
  deltas.fill(0);morph.needsUpdate=true;
}
// Keep original order and duplicate targets, including the highest bit.
// Replaying the final miss still updates guest scratch vectors and ray.far.
{
  const distant=new Mesh(mesh);
  distant.morphTargetInfluences![0]=moving.morphTargetInfluences![0];
  distant.position.set(50,0,0);distant.updateMatrixWorld();
  const group=Array.from({length:16},(_,i)=>i===0||i===15?moving:distant);
  const small=coords.slice(0,5);
  const rows=api!.filterSegments(small,samples,null,new Vector3(),new Vector3(),group,ray,0);
  check(rows.length===3,'expected two hits and the final miss');
  for(let i=0;i<2;i++){
    const subset=api!.segmentTargets(rows[i]);
    check(subset?.length===2&&subset[0]===moving&&subset[1]===moving,'target order or high bit lost');
    check(rows[i][0]===small[i*2+1][0]&&rows[i][1]===small[i*2+1][1],'endpoint identity changed');
  }
  check(api!.segmentTargets(rows[2])?.length===0&&!api!.segmentTargets(small[4]),'tail replay polluted input');
  const custom=small.slice();
  custom[Symbol.iterator]=function*(){yield small[0];} as typeof custom[typeof Symbol.iterator];
  check(api!.filterSegments(custom,samples,null,new Vector3(),new Vector3(),group,ray,0)===custom,'custom iterator');
}
moving.raycast=moving.raycast.bind(moving);
check(cast()===pairs,'custom segment callback');
delete (moving as any).raycast;
moving.scale.y=0;
moving.updateMatrixWorld();
check(cast()===pairs,'singular segment target');
check(!native.probeSegments(new Float64Array(6),new Float64Array(17),0),'stale handle');
api.dispose!();
check(native.stats().active===0,'probe snapshot leak');

function rotation(length:number,scale:number) {
  const count=length*3;
  const src=Float32Array.from({length:count},(_,i)=>Math.cos(i)*.07);
  const normal=Float32Array.from(src,(_,i)=>Math.sin(i*.7));
  const origin=Float32Array.from(src,v=>v+.214);
  const axis=Float32Array.from(src,(_,i)=>Math.cos(i*.8));
  const weights=Float32Array.from({length},(_,i)=>i%4?Math.sin(i):0);
  const out=new Float32Array(count+9).subarray(2,count+2);
  const outN=new Float32Array(normal.length+4).fill(-19).subarray(1,normal.length+1);
  const packed=new Int16Array(length*4);
  check(!api!.rotate(out,packed.slice(),src,packed,origin,packed,weights,scale),'raw interleaved rotation must fall back');
  const expected=out.slice(),expectedN=outN.slice();
  for (let i=0;i<weights.length;i++) {
    const theta=scale*weights[i],cos=Math.cos(theta),sin=Math.sin(theta);
    const k=3*i,dir=new Vector3().fromArray(axis,k);
    for (const vector of [false,true]) {
      const target=vector?expectedN:expected;
      const v=new Vector3().fromArray(vector?normal:src,k);
      if (!theta) {
        v.toArray(target,k);
        continue;
      }
      const pivot=vector?null:new Vector3().fromArray(origin,k);
      if (pivot) v.sub(pivot);
      const cross=new Vector3().crossVectors(dir,v).multiplyScalar(sin);
      const axial=dir.clone().multiplyScalar(dir.dot(v)).multiplyScalar(1-cos);
      v.multiplyScalar(cos);
      if (pivot) v.add(pivot);
      v.add(cross).add(axial).toArray(target,k);
    }
  }
  check(api!.rotate(out,outN,src,normal,origin,axis,weights,scale),'valid rotation rejected');
  check(out.every((v,i)=>Object.is(v,expected[i]))&&outN.every((v,i)=>Object.is(v,expectedN[i])),'rotation mismatch');
  check(!api!.rotate(src,outN,src,normal,origin,axis,weights,scale),'overlap');
  check(!api!.rotate(out,outN,src,normal,origin,axis,weights.subarray(1),scale),'wrong count');
  const invalid=new Float32Array(length).fill(1);
  invalid[invalid.length-1]=NaN;
  check(!native.rotateTriples(out,outN,src,normal,origin,axis,invalid,1,1),'invalid weight');
  check(out.every((v,i)=>Object.is(v,expected[i]))&&outN.every((v,i)=>Object.is(v,expectedN[i])),'partial write');
}
for (const n of [23,24,25,113,65537]) {
  for (const factor of [0,.35,-.723]) rotation(n,factor);
}

// Compare the native rigid mesh baker with Three's attribute readers and
// JS arithmetic. The selected index buffer need not use all source vertices.
{
  const index = new Uint32Array([4, 0, 1, 4, 1, 2]);
  const m = new Matrix4().set(0,-2,0,1, 1,0,0,2, 0,0,.5,-3, 0,0,0,1);
  for(const ArrayType of [Float32Array, Int16Array, Uint16Array, Int8Array, Uint8Array]) {
    const values = new ArrayType(5*8);
    for(let i=0;i<values.length;i++)values[i]=(i+1)*(i%2?1:-1);
    const interleaved = new InterleavedBuffer(values,8);
    const p = new InterleavedBufferAttribute(interleaved,3,1,ArrayType!==Float32Array);
    const n = new InterleavedBufferAttribute(interleaved,3,5,ArrayType!==Float32Array);
    const vector=[2,.75,-.5];
    const packed = bakeStatic(native,p,n,index,m.elements,65534,vector);
    check(packed?.indices.join()==='65534,65535,65536,65534,65536,65537','remapped indices');
    for(const [i,source] of [4,0,1,2].entries()) {
      const t = new Vector3().fromBufferAttribute(p,source).applyMatrix4(m);
      const u = new Vector3(-n.getY(source)*.5,n.getX(source),n.getZ(source)*2).normalize();
      for(let j=0;j<3;j++) {
        check(packed.position[i*3+j]===Math.fround(t.getComponent(j)), 'baked position');
        check(packed.normal[i*3+j]===Math.fround(u.getComponent(j)), 'baked normal');
        check(packed.vector![i*3+j]===vector[j], 'baked vector');
      }
    }
    check(!bakeStatic(native,p,n,new Uint16Array([0,5,2]),m.elements,0),'out-of-range static index');
    check(!bakeStatic(native,p,n,index,new Matrix4().makeScale(-1,1,1).elements,0),'mirrored static transform');
    const plain = bakeStatic(native,p,n,index,m.elements,0);
    check(plain&&!plain.vector&&plain.normal.length===12,'no per-instance vector');
    p.getZ=()=>1;
    check(!bakeStatic(native,p,n,index,m.elements,0),'custom static reader');
  }
}

// Count-only edge queries may drop definite intersections only when they
// can reproduce r187 winding, finite range, and the final observable ray.
{
  const mesh=new Mesh(new BoxGeometry(.73,4,.46,4,4,4));
  const original=mesh.geometry.attributes.position;
  const coordinates=new InterleavedBuffer(new Int16Array(4*original.count),4);
  const local=new InterleavedBufferAttribute(coordinates,3,1,true);
  for(let i=0;i<original.count;i++)local.setXYZ(i,original.getX(i)*.4,original.getY(i)*.4,original.getZ(i)*.4);
  mesh.geometry.setAttribute('position',local);
  mesh.geometry.computeBoundingBox();
  mesh.geometry.computeBoundingSphere();
  const caster=new Raycaster(),a=new Vector3(),b=new Vector3();
  let accelerated=0;
  for(const side of [0,1,2] as const)for(const reverse of [0,2,3,6,7]){
    mesh.material.side=side;
    mesh.rotation.set(.25,reverse*.22+.2,.65);
    mesh.scale.set(reverse%2?1.3:-.97,.92,1.04);
    mesh.position.set(.13,-.03,.02);
    mesh.updateMatrixWorld();
    const box=new Box3().setFromObject(mesh).expandByScalar(.005);
    function count(list:Iterable<number>,total=0){
      for(const i of list)for(let edge=0;edge<3;edge++){
        const flipped=!!(reverse&(1<<edge));
        const j=i+(flipped?(edge+1)%3:edge);
        const k=i+(flipped?edge:(edge+1)%3);
        a.fromBufferAttribute(point,index.getX(j)).applyMatrix4(world);
        b.fromBufferAttribute(point,index.getX(k)).applyMatrix4(world);
        if(!box.containsPoint(a)&&!box.containsPoint(b))continue;
        const length=a.distanceTo(b);
        if(length<1e-7)continue;
        caster.set(a,b.sub(a).divideScalar(length));caster.far=length;
        if(caster.intersectObjects([mesh],false).length)total++;
      }
      return [total,...a.toArray(),...b.toArray(),...caster.ray.origin.toArray(),...caster.ray.direction.toArray(),caster.far].join();
    }
    const oracle=count(Array.from({length:index.count/3},(_,i)=>i*3));
    a.set(100,100,100);b.copy(a);caster.far=0;
    const hits=api.segmentFaces(point,index,world,box,a,b,[mesh],caster,1e-7,7,reverse,0);
    accelerated+=hits.counted??0;
    check(count(hits,hits.counted)===oracle,'bulk ray mismatch '+side+' '+reverse);
  }
  check(accelerated>0,'bulk boolean queries bypassed');
  mesh.layers.set(2);
  const skipped=api.segmentFaces(point,index,world,worldBox,a,b,[mesh],caster,1e-7,3,0,0);
  check(!skipped.counted,'layer mismatch bypassed');
  api.dispose!();
  check(native.stats().active===0,'count query snapshot leak');
}
