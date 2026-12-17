// All colored surfaces are behind the primary camera. Changing a cutout
// or a shadow must change the corresponding reflection on the next frame.
import * as T from "three/webgpu";
import { Fn, materialReference, positionLocal, vec4 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok:unknown,msg:string){if(!ok)throw Error(msg)}

async function main() {
  const renderer = new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  renderer.setSize(innerWidth,innerHeight,false);
  await renderer.init();
  const pass = createHybridPass(renderer,{reflectionSamples:1,aoSamples:0,rayScale:1,lightRadius:0,
    reflectionMode:"hardware",denoiser:"off",diagnostics:true,effects:"world"});
  const camera = new T.OrthographicCamera(-4.5,4.5,3,-3,.1,20);
  camera.position.z=2;
  const scene = new T.Scene();
  const mirror = new T.Mesh(new T.PlaneGeometry(10,7),new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  scene.add(mirror);
  function panel(name:string, x:number, y:number, z:number, mat:T.Material, g=new T.PlaneGeometry(2.5,2.5)) {
    const o = new T.Mesh(g,mat);
    o.name = name;
    o.position.set(x,y,z);
    o.rotation.y = Math.PI;
    scene.add(o);
    return o;
  }
  async function capture(name:string, direct=false) {
    await next();
    camera.lookAt(0,0,direct ? 4 : 0);
    if (direct) renderer.render(scene,camera);
    else {
      pass.render(scene,camera);
      const report=pass.diagnostics!;
      check(pass.stats.active && !report.counts.risk && !report.counts.raster,
        JSON.stringify(report.draws.filter(d=>d.coverage==="risk"||d.coverage==="raster")));
    }
    __native.sys.shot(__THREERT_SHOT_DIR__+"/compat-"+name+".png");
  }

  const white = new T.MeshBasicMaterial();
  const hash = new T.MeshBasicMaterial({alphaHash:true,opacity:.34});
  const wire = new T.MeshBasicMaterial({wireframe:true,vertexColors:true});
  const grid = new T.PlaneGeometry(2.5,2.5,6,6);
  grid.setAttribute("color",new T.Float32BufferAttribute(new Float32Array(grid.attributes.position.count*3).fill(1),3));
  const coverage = new T.MeshBasicMaterial({alphaToCoverage:true,alphaTest:.4,opacity:.2});
  panel("hash",-3,1.5,4,hash);
  panel("wire",0,1.5,4,wire,grid);
  panel("coverage",3,1.5,4,coverage);
  const blends:T.Material[]=[];
  for (let i=0;i<3;i++) {
    const m = new T.MeshBasicMaterial({color:new T.Color(.125,.0625,.25),transparent:true,depthWrite:false,
      blending:T.CustomBlending,blendSrc:T.OneFactor,blendDst:T.OneFactor,
      blendEquationAlpha:T.AddEquation,blendSrcAlpha:T.ZeroFactor,blendDstAlpha:T.OneFactor});
    if (i===0) m.blendEquation=T.ReverseSubtractEquation;
    if (i===1) m.blendSrc=T.OneMinusDstColorFactor;
    if (i===2) {m.blendSrc=T.DstColorFactor;m.blendDst=T.ZeroFactor;}
    blends.push(m);
    const x=(i-1)*3;
    panel("custom"+i,x,-1.5,4,m);
    panel("background"+i,x,-1.5,5,new T.MeshBasicMaterial({color:new T.Color(.5,.3,.75)}));
  }
  await capture("surface");
  check(pass.stats.maskedGroups===3 && pass.stats.transparentGroups===3,JSON.stringify(pass.stats));
  await capture("steady");
  check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt,"static coverage rebuilt geometry");
  for(const m of blends) m.blending=T.NormalBlending;
  await capture("normal-blend");
  for(const m of blends) m.blending=T.CustomBlending;
  await capture("custom-restored");
  check(pass.stats.pipelineSource==="cache","custom blend variant not reused");
  await capture("direct",true);
  hash.opacity=.72;
  coverage.opacity=.9;
  await capture("edited");
  check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt,"alpha edit rebuilt geometry");

  const transformed=new T.MeshBasicNodeMaterial({wireframe:true,vertexColors:true});
  transformed.positionNode=positionLocal;
  const original=scene.getObjectByName("wire") as T.Mesh;
  original.material=transformed;
  await capture("gpu-wire");
  original.geometry=grid.toNonIndexed();
  await capture("nonindexed-wire");

  scene.clear().add(mirror);
  renderer.shadowMap.enabled=true;
  const sun = new T.DirectionalLight(0xffffff,.6);
  sun.position.set(5,0,-5);
  sun.castShadow=true;
  sun.shadow.mapSize.set(1024,1024);
  scene.add(sun);
  const catcher=panel("shadows",0,0,5,new T.ShadowMaterial(),new T.PlaneGeometry(10,6));
  catcher.receiveShadow=true;
  panel("back",0,0,6,white,new T.PlaneGeometry(10,6));
  const graph=new T.MeshBasicNodeMaterial({alphaTest:.4,side:T.DoubleSide});
  const tint=materialReference("tint","color");
  const opacity=materialReference("userData.amount","float");
  graph.colorNode=Fn(()=>vec4(tint as unknown as T.Node<"color">,opacity as unknown as T.Node<"float">))();
  const a=Object.assign(new T.NodeMaterialInstance(graph),{tint:new T.Color(1,0,0)});
  const b=Object.assign(new T.NodeMaterialInstance(graph),{tint:new T.Color(0,1,0)});
  a.userData.amount=1;
  b.userData.amount=0;
  const shape=new T.PlaneGeometry(1.2,2);
  const left=panel("left",0,0,3,a,shape);
  const right=panel("right",3,0,3,b,shape);
  left.castShadow=right.castShadow=true;
  await capture("shared-direct",true);
  await capture("shared");
  check(pass.diagnostics?.draws.find(d=>d.object==="shadows")?.hitModel==="shadow","shadow model");
  a.userData.amount=0;
  b.userData.amount=1;
  await capture("swapped-direct",true);
  await capture("swapped");
  catcher.material=new T.ShadowNodeMaterial({opacity:.5});
  b.tint.setRGB(0,0,1);
  await capture("faded");
  catcher.receiveShadow=false;
  await capture("disabled");
  await next();
  pass.dispose();
  renderer.dispose();
  console.log("material compatibility checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
