// The reference is evaluated independently using Three's original vertices
// and its public skin/morph transforms. The camera turns away for mirror shots.
import * as T from "three/webgpu";
import { attribute, instanceIndex, positionGeometry, positionLocal, uniform, uv, vec3 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok:unknown,msg:string){if(!ok)throw Error(msg)}

async function main(){
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const pass=createHybridPass(r,{reflectionSamples:1,aoSamples:0,rayScale:1,diagnostics:true,
    denoiser:"off",reflectionMode:"hardware",lightRadius:0});
  const camera=new T.OrthographicCamera(-4.5,4.5,3,-3,.1,18);
  camera.position.z=2;
  const scene=new T.Scene();
  const mirror=new T.Mesh(new T.PlaneGeometry(10,7),new T.MeshStandardNodeMaterial({roughness:.025,metalness:1}));
  scene.add(mirror);
  const height=new T.DataTexture(new Uint8Array([255,0,0,255]),1,1);
  height.needsUpdate=true;
  const make=(color:number)=>{
    // No gloss, so Three alone can draw the reference.
    const m=new T.MeshLambertNodeMaterial({color:0,emissive:color,displacementMap:height,
      displacementScale:.25,displacementBias:-.0625,side:T.DoubleSide});
    // Read BOTH poses. A folded local=geometry shortcut would silently get
    // the starting shape right and the moving shape wrong.
    m.positionNode=positionLocal.add(vec3(positionGeometry.x.mul(.25),positionLocal.z,0));
    return m;
  };
  const morph=new T.PlaneGeometry(1.6,2,5,4);
  morph.morphTargetsRelative=true;
  const delta=morph.attributes.position.clone();
  for(let i=0;i<delta.count;i++)delta.setXYZ(i,.75,.5*delta.getX(i),0);
  morph.morphAttributes.position=[delta as T.BufferAttribute];
  const first=new T.Mesh(morph,make(0xff6600));
  const skinned=new T.PlaneGeometry(1.6,2,5,4);
  const count=skinned.attributes.position.count;
  skinned.setAttribute("skinIndex",new T.Uint16BufferAttribute(new Uint16Array(count*4),4));
  skinned.setAttribute("skinWeight",new T.Float32BufferAttribute(Array.from({length:count*4},(_,i)=>i%4?0:1),4));
  const bone=new T.Bone();
  const second=new T.SkinnedMesh(skinned,make(0x44ffaa));
  second.add(bone);
  second.bind(new T.Skeleton([bone]));
  const animated=[first,second];
  for (const [i,o] of animated.entries()) {
    o.position.set(i?2.25:-2.25,0,4);
    o.rotation.y=Math.PI;
    o.frustumCulled=false;
    scene.add(o);
  }
  function bake(o:typeof first|typeof second) {
    const g=new T.PlaneGeometry(1.6,2,5,4);
    const p=g.attributes.position, rest=o.geometry.attributes.position;
    const v=new T.Vector3();
    for(let i=0;i<p.count;i++){
      o.getVertexPosition(i,v);
      v.z+=o.material.displacementScale+o.material.displacementBias;
      p.setXYZ(i,v.x+.25*rest.getX(i),v.y+v.z,v.z);
    }
    const copy=new T.Mesh(g,new T.MeshBasicMaterial({color:o.material.emissive,side:T.DoubleSide}));
    copy.position.copy(o.position);
    copy.quaternion.copy(o.quaternion);
    return copy;
  }
  async function capture(name:string,direct=false,raw=false){
    await next();
    camera.lookAt(0,0,direct?4:0);
    if(raw)r.render(scene,camera);
    else {
      pass.render(scene,camera);
      check(pass.stats.active && !pass.stats.skippedMeshes,"stack "+JSON.stringify(pass.diagnostics));
    }
    __native.sys.shot(__THREERT_SHOT_DIR__+"/stack-"+name+".png");
  }
  await pass.compileAsync(scene,camera);
  check(!pass.stats.active && !pass.stats.deformationUploadBytes,"preview wrote live vertex data");
  for (const [index,weight] of [.25,.875].entries()){
    first.morphTargetInfluences![0]=weight;
    bone.position.set(-.5*weight,.62*weight,0);
    second.material.displacementScale=weight;
    await capture("raw"+index,true,true);
    await capture("camera"+index,true);
    check(pass.stats.deformedVertices===count*2,"did not run both stacks "+JSON.stringify(pass.stats));
    await capture("mirror"+index);
    check(!pass.stats.deformedVertices && !pass.stats.blasBuilds && !pass.stats.preparedVertexBytes,"unchanged pose rebuilt");
    const copies=animated.map(bake);
    scene.remove(...animated).add(...copies);
    await capture("baked"+index);
    scene.remove(...copies).add(...animated);
  }
  scene.remove(...animated);
  const tint=vec3(uv(),.9);
  const shifted=new T.MeshBasicNodeMaterial({side:T.DoubleSide});
  const sway=attribute("sway","float");
  shifted.positionNode=positionLocal.add(vec3(0,positionLocal.x.mul(.2).add(sway),instanceIndex.toFloat().mul(.02)));
  shifted.colorNode=tint;
  const base=new T.PlaneGeometry(1.3,1.8,5,3);
  const values=new T.InstancedBufferAttribute(new Float32Array([.3,.55,-.4,-.1]),1);
  base.setAttribute("sway",values);
  const field=new T.InstancedMesh<T.BufferGeometry,typeof shifted>(base,shifted,4);
  field.position.z=4;
  field.rotation.y=Math.PI;
  field.frustumCulled=false;
  function place(i:number,x:number,y:number) {
    field.setMatrixAt(i,new T.Matrix4().makeScale(.7+.12*i,1-.09*i,1).setPosition(x,y,0));
    field.instanceMatrix.needsUpdate=true;
  }
  for(let i=0;i<4;i++) {
    place(i,i*2-3,0);
    field.setColorAt(i,new T.Color(.2+i*.22,.95-i*.2,.35));
  }
  scene.add(field);
  function bakedInstances(){
    return Array.from({length:field.count},(_,i)=>{
      const g=base.clone(), p=g.attributes.position;
      const matrix=new T.Matrix4();
      field.getMatrixAt(i,matrix);
      const v=new T.Vector3();
      for(let k=0;k<p.count;k++) {
        v.fromBufferAttribute(p,k).applyMatrix4(matrix);
        p.setXYZ(k,v.x,v.y+.2*v.x+values.getX(i),v.z+i*.02);
      }
      const m=new T.MeshBasicNodeMaterial({side:T.DoubleSide});
      if(field.instanceColor) {
        const color=new T.Color();
        field.getColorAt(i,color);
        m.colorNode=tint.mul(vec3(color.r,color.g,color.b));
      } else {
        m.colorNode=tint.mul(.55+.15*i);
        m.maskNode=uv().x.greaterThan(.13+.15*i);
      }
      const o=new T.Mesh(g,m);
      o.position.copy(field.position);
      o.quaternion.copy(field.quaternion);
      return o;
    });
  }
  await pass.compileAsync(scene,camera);
  for(let i=0;i<4;i++){
    if(i===1) {
      values.setX(0,-.8);values.needsUpdate=true;
      place(3,3.1,.7);
    } else if(i===2) {
      field.count=3;
      field.geometry=base.toNonIndexed();
      field.geometry.setAttribute("sway",values);
    } else if(i===3) {
      // No instanceColor. A single shared hit row must still expose the
      // local triangle, UVs and instanceIndex to both mask and color.
      field.instanceColor=null;
      shifted.colorNode=tint.mul(instanceIndex.toFloat().mul(.15).add(.55));
      shifted.maskNode=uv().x.greaterThan(instanceIndex.toFloat().mul(.15).add(.13));
      shifted.needsUpdate=true;
      place(0,-2.9,.3);
    }
    await capture("instanced-raw"+i,true,true);
    await capture("instanced-camera"+i,true);
    check(pass.stats.deformedVertices===field.geometry.attributes.position.count*field.count &&
      pass.stats.instances===2,"instance dispatch "+JSON.stringify(pass.stats));
    await capture("instanced-mirror"+i);
    check(!pass.stats.deformedVertices && !pass.stats.deformationUploadBytes && !pass.stats.blasBuilds,"unchanged instances rebuilt");
    const copies=bakedInstances();
    scene.remove(field).add(...copies);
    await capture("instanced-baked"+i);
    scene.remove(...copies).add(field);
  }
  // Resize the same indexed draw in place. Inserting the references
  // between steps would retire its buffers and miss stale tail triangles.
  field.geometry=base;
  const prefixReferences:T.Mesh[][]=[];
  for(const [i,n] of [2,4,1,3,4].entries()){
    field.count=n;
    await capture("prefix-raw"+i,true,true);
    await capture("prefix-camera"+i,true);
    check(pass.stats.deformedVertices===n*base.attributes.position.count &&
      pass.stats.triangles===2+n*base.index!.count/3,"live prefix "+JSON.stringify(pass.stats));
    await capture("prefix-mirror"+i);
    check(!pass.stats.blasBuilds && !pass.stats.deformationUploadBytes,"unchanged prefix rebuilt");
    prefixReferences.push(bakedInstances());
  }
  scene.remove(field);
  for(const [i,copies] of prefixReferences.entries()){
    scene.add(...copies);
    await capture("prefix-baked"+i);
    scene.remove(...copies);
  }
  // setMorphAt stores each copy's weights in a separate texture row.
  // Five targets cross a vec4 boundary, and authored normals change too.
  const shape=new T.PlaneGeometry(1.4,1.7,4,3);
  shape.morphTargetsRelative=true;
  const positions=shape.attributes.position;
  const deltas:T.BufferAttribute[]=[],directions:T.BufferAttribute[]=[];
  for(let j=0;j<5;j++){
    const v=new T.Float32BufferAttribute(new Float32Array(positions.count*3),3);
    const n=v.clone();
    for(let k=0;k<positions.count;k++){
      const x=positions.getX(k),y=positions.getY(k);
      v.setXYZ(k,.10*(j-2)*y,(j-2)*.54+.27*x,.015*j*x);
      n.setXYZ(k,(j-2)*.48,.4*x+.34,.1*y);
    }
    deltas.push(v);
    directions.push(n);
  }
  shape.morphAttributes.position=deltas;
  shape.morphAttributes.normal=directions;
  const shift=new T.InstancedBufferAttribute(new Float32Array([.39,-.45,-.25,.58]),1);
  shape.setAttribute("drift",shift);
  const surface=new T.MeshNormalNodeMaterial({side:T.DoubleSide});
  const school=new T.InstancedMesh(shape,surface,4);
  const inspect=new T.Mesh(shape,surface);
  school.frustumCulled=false;
  school.position.z=4;
  school.rotation.y=Math.PI;
  for(let j=0;j<4;j++)school.setMatrixAt(j,new T.Matrix4().makeTranslation(2*j-3,0,0));
  scene.add(school);
  const references:T.Mesh[][]=[];
  for(let i=0;i<3;i++) {
    for(let j=0;j<4;j++) {
      const w=inspect.morphTargetInfluences!;
      w.fill(0);
      w[(j+2*i)%5]=.77;
      w[(j+4)%5]+=.23;
      school.setMorphAt(j,inspect);
    }
    school.morphTexture!.needsUpdate=true;
    if(i===1) {
      surface.positionNode=positionLocal.add(vec3(positionGeometry.x.mul(.18),
        attribute("drift","float").add(instanceIndex.toFloat().mul(.07)),0));
      surface.needsUpdate=true;
    }
    if(i<2)await pass.compileAsync(scene,camera);
    await capture("morph-raw"+i,true,true);
    await capture("morph-camera"+i,true);
    const s=pass.stats;
    check(!pass.diagnostics!.counts.risk && s.deformedVertices===school.count*positions.count &&
      s.blasBuilds===1 && !s.preparedVertexBytes,"morph geometry "+JSON.stringify(s));
    if(i===2)check(s.deformationUploadBytes<1024,"weights re-uploaded targets "+JSON.stringify(s));
    await capture("morph-mirror"+i);
    check(!pass.stats.deformationUploadBytes && !pass.stats.blasBuilds && !pass.stats.tlasBuilt,"static morph rebuilt");
    const copies=Array.from({length:school.count},(_,j)=>{
      school.getMorphAt(j,inspect);
      const g=new T.PlaneGeometry(1.4,1.7,4,3);
      const v=new T.Vector3(),n=new T.Vector3(),delta=new T.Vector3();
      for(let k=0;k<positions.count;k++){
        inspect.getVertexPosition(k,v);
        n.fromBufferAttribute(shape.attributes.normal,k);
        directions.forEach((d,index)=>n.addScaledVector(delta.fromBufferAttribute(d,k),inspect.morphTargetInfluences![index]));
        if(i) { v.x+=.18*positions.getX(k); v.y+=shift.getX(j)+j*.07; }
        g.attributes.position.setXYZ(k,v.x+2*j-3,v.y,v.z);
        g.attributes.normal.setXYZ(k,n.x,n.y,n.z);
      }
      const o=new T.Mesh(g,new T.MeshNormalNodeMaterial({side:T.DoubleSide}));
      o.position.copy(school.position);
      o.quaternion.copy(school.quaternion);
      return o;
    });
    references.push(copies);
  }
  scene.remove(school);
  for(const [i,copies] of references.entries()){
    scene.add(...copies);
    await capture("morph-baked"+i);
    scene.remove(...copies);
  }
  // Three adjacent groups share vertices along both seams. Two of the
  // groups move independently and the middle group stays in local space.
  const lift=uniform(.85);
  const left=new T.MeshBasicNodeMaterial({color:0xff3525,side:T.DoubleSide});
  const right=new T.MeshBasicNodeMaterial({color:0x3480ff,side:T.DoubleSide});
  const fixed=new T.MeshBasicMaterial({color:0x21ff54,side:T.DoubleSide});
  left.positionNode=positionLocal.add(vec3(0,lift.add(instanceIndex.toFloat().mul(.4)),0));
  right.positionNode=positionLocal.add(vec3(0,-1.2,0));
  const panel=new T.PlaneGeometry(3.6,1.5,3,1);
  const topology=[...panel.index!.array];
  const grouped=new T.InstancedMesh(panel,[left,fixed,right],2);
  grouped.frustumCulled=false;
  grouped.position.z=4;
  for(let i=0;i<2;i++)grouped.setMatrixAt(i,new T.Matrix4().makeTranslation(i?2.1:-2.1,0,0));
  scene.add(grouped);
  for(let i=0;i<3;i++){
    if(i!==1) {
      const offset=i===2 ? 1 : 0;
      panel.setIndex(offset ? [0,...topology] : topology);
      panel.clearGroups();
      panel.addGroup(offset,3,0);
      panel.addGroup(offset+3,3,0);
      panel.addGroup(offset+6,6,1);
      panel.addGroup(offset+12,6,2);
    } else lift.value=1.4;
    if(!i)await pass.compileAsync(scene,camera);
    await capture("groups-raw"+i,true,true);
    await capture("groups-camera"+i,true);
    const s=pass.stats;
    check(s.materialGroups===4 && !pass.diagnostics!.counts.risk && !pass.diagnostics!.counts.raster,
      "group layout "+JSON.stringify(pass.diagnostics));
    if(i===1)check(s.blasBuilds===1 && s.deformedVertices===2*panel.attributes.position.count,
      "rebuilt a stationary group "+JSON.stringify(s));
    await capture("groups-mirror"+i);
    check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt && !pass.stats.deformedVertices,"repeated group rebuilt");
    // Independent CPU reference builds the three strips without sharing
    // vertex IDs, materials or acceleration structures.
    const strips:T.Mesh[]=[];
    for(let copy=0;copy<2;copy++)for(let stripe=0;stripe<3;stripe++){
      const m=[left,fixed,right][stripe];
      const o=new T.Mesh(new T.PlaneGeometry(1.2,1.5),new T.MeshBasicMaterial({color:m.color,side:T.DoubleSide}));
      o.position.set((copy?2.1:-2.1)+1.2*(stripe-1),[lift.value+.4*copy,0,-1.2][stripe],4);
      strips.push(o);
    }
    scene.remove(grouped).add(...strips);
    await capture("groups-baked"+i);
    scene.remove(...strips).add(grouped);
    if(!i)await capture("groups-restored");
  }
  await next();
  pass.dispose();r.dispose();
  console.log("vertex stack checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
