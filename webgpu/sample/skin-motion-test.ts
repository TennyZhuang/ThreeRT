// A fully off-camera, four-influence skin. The reference uses the public
// CPU transforms and fresh buffers, never the hybrid deformation shader.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __THREERT_BENCH_FRAMES__: number;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok:unknown,msg:string){ if(!ok) throw Error(msg); }

async function main() {
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const scene=new T.Scene();
  const camera=new T.OrthographicCamera(-4.5,4.5,3,-3,.1,24);
  camera.position.z=2;
  const mirror=new T.Mesh(new T.PlaneGeometry(10,7),new T.MeshStandardMaterial({metalness:1,roughness:.02}));
  scene.add(mirror);
  const benchmark = typeof __THREERT_BENCH_FRAMES__ === "number" ? __THREERT_BENCH_FRAMES__ : 0;
  const steps = benchmark ? 255 : 48;
  const grid = () => new T.PlaneGeometry(6,3,steps,steps);
  const geometry=grid();
  const pos=geometry.attributes.position;
  const indices=new T.Uint16BufferAttribute(new Uint16Array(4*pos.count),4);
  const weights=new T.Float32BufferAttribute(new Float32Array(4*pos.count),4);
  const delta=new T.Float32BufferAttribute(new Float32Array(3*pos.count),3);
  const normal=delta.clone();
  for(let i=0;i<pos.count;i++) {
    const x=pos.getX(i),y=pos.getY(i);
    const u=x/6+.5, v=1-u;
    indices.setXYZW(i,0,1,2,3);
    weights.setXYZW(i,v*v*v,3*v*v*u,3*v*u*u,u*u*u);
    delta.setXYZ(i,.17*Math.sin(3*y),.37*Math.sin(2*x),.52*Math.cos(2*x+y));
    normal.setXYZ(i,.8*Math.sin(2*x+y),.44*Math.cos(3*y),0);
  }
  geometry.setAttribute("skinIndex",indices).setAttribute("skinWeight",weights);
  geometry.morphTargetsRelative=true;
  geometry.morphAttributes.position=[delta];
  geometry.morphAttributes.normal=[normal];
  const mat=new T.MeshNormalMaterial({side:T.DoubleSide});
  const skin=new T.SkinnedMesh(geometry,mat);
  skin.position.set(.2,-.08,4.5);
  skin.rotation.y=Math.PI;
  skin.frustumCulled=false;
  const bones=Array.from({length:4},(_,i)=>{
    const b=new T.Bone();
    b.position.x=2*i-3;
    return b;
  });
  skin.add(...bones);
  skin.bind(new T.Skeleton(bones));
  scene.add(skin);
  function animate(t:number) {
    for (const [i,b] of bones.entries()) {
      const a=t+2*i;
      b.rotation.set(.74*Math.cos(a),.34*Math.cos(2*a),.49*Math.sin(a));
      b.position.y=.66*Math.sin(a);
      b.scale.y=1+.12*Math.cos(a);
    }
    skin.morphTargetInfluences![0]=.45+.52*Math.sin(1.4*t);
  }
  const options={shadows:false,aoSamples:0,reflectionSamples:1,rayScale:1,
    reflectionMode:"hardware",denoiser:"off"} as const;
  const pass=createHybridPass(r,options);
  await pass.compileAsync(scene,camera);
  if (benchmark) {
    for (let i=0;i<benchmark;i++) {
      await next();
      animate(.045*i);
      pass.render(scene,camera);
      if (i===0 || i===benchmark-1) {
        const s=pass.stats;
        console.log("pose",i,JSON.stringify({active:s.active,triangles:s.triangles,blasBuilds:s.blasBuilds,
          deformed:s.deformedVertices,prepared:s.preparedVertexBytes,normal:s.normalUploadBytes,
          deformation:s.deformationUploadBytes}));
      }
    }
  } else {
    const ref=createHybridPass(r,options);
    const shot=(name:string)=>__native.sys.shot(__THREERT_SHOT_DIR__+"/skin-"+name+".png");
    for(let frame=0;frame<3;frame++) {
      await next();
      animate(.6+1.2*frame);
      pass.render(scene,camera);
      const s=pass.stats;
      check(s.active && !s.preparedVertexBytes && s.deformedVertices===pos.count && s.blasBuilds===(frame?1:2),"GPU skin "+JSON.stringify(s));
      check(!frame || (s.deformationUploadBytes<1024 && !s.normalUploadBytes),"pose re-uploaded source tables");
      shot("mirror"+frame);
      await next();
      pass.render(scene,camera);
      check(!pass.stats.blasBuilds && !pass.stats.deformationUploadBytes && !pass.stats.deformedVertices,"pose not retained");
      const copy=new T.Mesh(grid(),mat);
      const v=new T.Vector3(), d=new T.Vector4();
      const attr=copy.geometry.attributes;
      for(let i=0;i<pos.count;i++) {
        skin.getVertexPosition(i,v);
        attr.position.setXYZ(i,v.x,v.y,v.z);
        const w=skin.morphTargetInfluences![0];
        d.set(w*normal.getX(i),w*normal.getY(i),1,0);
        skin.applyBoneTransform(i,d);
        v.set(d.x,d.y,d.z).normalize();
        attr.normal.setXYZ(i,v.x,v.y,v.z);
      }
      copy.position.copy(skin.position);
      copy.quaternion.copy(skin.quaternion);
      scene.remove(skin).add(copy);
      await next();
      ref.render(scene,camera);
      shot("baked"+frame);
      scene.remove(copy).add(skin);
      copy.geometry.dispose();
    }
    ref.dispose();
    console.log("skin motion checks passed");
  }
  pass.dispose();r.dispose();
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
