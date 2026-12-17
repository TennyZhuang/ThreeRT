// Compare independently baked Three.js geometry to GPU poses. The mirror
// sees the back of the camera, so screen-space reuse cannot hide errors.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok:unknown,msg:string) { if(!ok) throw Error(msg); }

function panel(relative:boolean,alpha:boolean,base:boolean) {
  const g = new T.PlaneGeometry(1.6,2.45,12,12);
  const p = g.attributes.position;
  const colors = new T.Float32BufferAttribute(new Float32Array(4*p.count),4);
  const pose = new T.Float32BufferAttribute(new Float32Array(3*p.count),3);
  const rgb = new T.Float32BufferAttribute(new Float32Array((alpha?4:3)*p.count),alpha?4:3);
  for (let i=0;i<p.count;i++) {
    const x=p.getX(i),y=p.getY(i);
    colors.setXYZW(i,.94,.12,.03,x*x+y*y<.32?.14:1);
    pose.setXYZ(i,.34*y+(relative?0:x),.27*x+(relative?0:y),0);
    rgb.setXYZ(i,.03-(relative?.94:0),.3+.22*(x+.8)-(relative?.12:0),1-(relative?.03:0));
    if (alpha) rgb.setW(i,(x>0 && y>0?.12:1)-(relative ? colors.getW(i):0));
  }
  if (base) g.setAttribute("color",colors);
  g.morphTargetsRelative=relative;
  g.morphAttributes.position=[pose];
  g.morphAttributes.color=[rgb];
  return g;
}

function baked(g:T.BufferGeometry,weight:number,tint:T.Color) {
  const color = g.getAttribute("color"), target = g.morphAttributes.color![0];
  const output = new T.PlaneGeometry(1.6,2.45,12,12);
  const p = output.attributes.position;
  const attr = new T.Float32BufferAttribute(new Float32Array(4*p.count),4);
  const m = new T.Mesh(g,new T.MeshBasicMaterial());
  m.morphTargetInfluences![0]=weight;
  const v = new T.Vector3();
  for (let i=0;i<p.count;i++) {
    m.getVertexPosition(i,v);
    p.setXYZ(i,v.x,v.y,v.z);
    const base=g.morphTargetsRelative?1:1-weight;
    const a=color?.getW(i)??1;
    attr.setXYZW(i,
      (color?.getX(i)??1)*base*tint.r+weight*target.getX(i),
      (color?.getY(i)??1)*base*tint.g+weight*target.getY(i),
      (color?.getZ(i)??1)*base*tint.b+weight*target.getZ(i),
      target.itemSize===4 ? a*base+weight*target.getW(i):a);
  }
  m.material.dispose();
  return output.setAttribute("color",attr);
}

async function main() {
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const pass=createHybridPass(r,{shadows:false,aoSamples:0,reflectionSamples:1,rayScale:1,diagnostics:true,
    reflectionMode:"hardware",denoiser:"off"});
  // A separate pass keeps reference draws from evicting the live poses.
  const reference=createHybridPass(r,{shadows:false,aoSamples:0,reflectionSamples:1,rayScale:1,
    reflectionMode:"hardware",denoiser:"off"});
  const scene=new T.Scene();
  const camera=new T.OrthographicCamera(-4.5,4.5,3,-3,.1,24);
  camera.position.z=2;
  scene.add(new T.Mesh(new T.PlaneGeometry(10,7),new T.MeshStandardMaterial({metalness:1,roughness:.025})));
  const material=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,alphaTest:.48});
  // Two objects deliberately share their targets and material, with
  // independent weights. No geometry clone is allowed on pose changes.
  const shared=panel(false,true,true);
  const plain=panel(false,false,false);
  const meshes=[shared,shared,plain].map(g=>new T.Mesh(g,material));
  const transform=(o:T.Mesh,x:number)=>{
    o.position.set(x,0,4);
    o.rotation.y=Math.PI;
  };
  meshes.forEach((o,i)=>transform(o,(i-1)*2.5));
  const capture=async(name:string,direct=false,raw=false)=>{
    await next();
    camera.lookAt(0,0,direct?4:0);
    if(raw) r.render(scene,camera);
    else {
      const active=name.includes("baked")?reference:pass;
      active.render(scene,camera);
      check(active.stats.active && !active.stats.skippedMeshes,"active "+JSON.stringify(active.diagnostics));
    }
    __native.sys.shot(__THREERT_SHOT_DIR__+"/animated-"+name+".png");
  };
  for(const prefix of ["shared-","copies-","absolute-","single-","resize-"]) {
    const instanced = prefix !== "shared-";
    const prototype=panel(prefix==="copies-" || prefix==="resize-",prefix==="absolute-",true);
    const instance=new T.InstancedMesh(prototype,material,prefix==="single-"?1:4);
    const source=new T.Mesh(prototype,material);
    let before=0, after=0;
    instance.onBeforeRender=function(_r,_s,_c,g) {
      check(this===instance && g===prototype,"proxy leaked to onBeforeRender");
      before++;
    };
    instance.onAfterRender=function(_r,_s,_c,g) {
      check(this===instance && g===prototype,"proxy leaked to onAfterRender");
      after++;
    };
    instance.frustumCulled=false;
    transform(instance,0);
    for (let i=0;i<instance.count;i++) {
      instance.setMatrixAt(i,new T.Matrix4().makeTranslation(2*i-3,0,0));
      instance.setColorAt(i,new T.Color(1,.55+i*.1,.32));
    }
    const group=instanced?[instance]:meshes;
    scene.add(...group);
    for(let frame=0;frame<3;frame++) {
      if(prefix==="resize-") instance.count=[4,1,3][frame];
      const baseEdit=prefix==="absolute-" && frame===2;
      if (baseEdit) {
        // The target is immutable. Only the base color and alpha change,
        // without recompiling the application or replacing the geometry.
        const color=prototype.getAttribute("color");
        for(let i=0;i<color.count;i++) color.setXYZW(i,.05,.85,.12,.7);
        color.needsUpdate=true;
      }
      const copies:T.Mesh[]=[];
      const count=instanced?instance.count:meshes.length;
      for(let i=0;i<count;i++) {
        const w=[.125,.625,.925,.375][(frame+i)%4];
        const tint=new T.Color();
        if(instanced) {
          source.morphTargetInfluences![0]=w;
          instance.setMorphAt(i,source);
          instance.getColorAt(i,tint);
        } else meshes[i].morphTargetInfluences![0]=w;
        const copy=new T.Mesh(baked(instanced?prototype:meshes[i].geometry,w,tint),material);
        transform(copy,instanced?3-i*2:meshes[i].position.x);
        copies.push(copy);
      }
      if(instanced) instance.morphTexture!.needsUpdate=true;
      const original=instance.morphTargetInfluences;
      const raw=prefix==="shared-" || prefix==="copies-";
      if(!frame || !raw && !baseEdit) await pass.compileAsync(scene,camera);
      if(raw) await capture(prefix+"raw"+frame,true,true);
      before=after=0;
      await capture(prefix+"camera"+frame,true);
      if (instanced) check(before>0 && before===after,"unbalanced draw callbacks");
      const stats=pass.stats;
      console.log("animated",prefix,frame,stats.deformedVertices,stats.deformationUploadBytes,stats.preparedVertexBytes);
      check(!stats.preparedVertexBytes && stats.deformedVertices===count*shared.attributes.position.count,"pose not on GPU");
      check(!frame || baseEdit || prefix==="resize-" || stats.deformationUploadBytes<1024,"source re-upload on weight change");
      await capture(prefix+"mirror"+frame);
      check(!pass.stats.deformedVertices && !pass.stats.deformationUploadBytes && !pass.stats.blasBuilds,"stable pose rebuilt");
      check(instance.morphTargetInfluences===original && instance.geometry===prototype,"changed application morphs");
      scene.remove(...group).add(...copies);
      await capture(prefix+"baked"+frame);
      await capture(prefix+"reference"+frame,true,true);
      scene.remove(...copies).add(...group);
      for(const copy of copies)copy.geometry.dispose();
    }
    scene.remove(...group);
  }
  reference.dispose();pass.dispose();r.dispose();
  console.log("animated surface checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
