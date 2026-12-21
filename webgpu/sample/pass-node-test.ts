// A real r187 RenderPipeline, including an actively sampled second attachment.
// The reference on the right is the game's normal buffer, not the RT prepass.
import * as T from "three/webgpu";
import { mrt, normalView, output, pass, screenUV, vec4, texture, uniform } from "three/tsl";
import { enableHybridRayTracing } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: { sys: {exit(code:number):void; shot(path:string):void} };
function check(value: unknown, message: string) { if (!value) throw Error(message); }
const next = () => new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
async function main() {
  const r = new T.WebGPURenderer({ canvas: __threertGpuCanvas, antialias:false });
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const scene = new T.Scene();
  const cam = new T.PerspectiveCamera(40,innerWidth/innerHeight,0.1,100);
  cam.position.set(0,2.1,5);
  cam.lookAt(0,.4,0);
  const sun = new T.DirectionalLight(0xffe5b5,3);
  sun.position.set(2,4,1);
  sun.castShadow = true;
  const ball = new T.Mesh(new T.SphereGeometry(.67,32,24),new T.MeshStandardMaterial({color:0xc6345d,roughness:.33}));
  ball.position.set(-1,.9,0);
  ball.castShadow=true;
  const twin = ball.clone();
  twin.position.x=1;
  const floor = new T.Mesh(new T.BoxGeometry(9,.2,6),new T.MeshStandardMaterial({color:0x97d0df,roughness:.18,metalness:.45}));
  floor.receiveShadow=true;
  scene.add(sun,ball,twin,floor,new T.AmbientLight(0x99ccff,.65));
  const rt = enableHybridRayTracing(r,{ quality:"medium",upscaler:"off",diagnostics:true,denoiser:"off",shadowSamples:1,
    reflectionMode:"hardware",rayScale:1,reflectionSamples:1,diffuseSamples:0,aoSamples:0 });
  const draw = async (pipeline:T.RenderPipeline, name:string) => {
    await next();
    pipeline.render();
    check(!r.getMRT() && !r.getRenderTarget() && !r.getRenderObjectFunction(),"render state leaked");
    __native.sys.shot(__THREERT_SHOT_DIR__+"/pass-"+name+".png");
  };
  const color = pass(scene,cam);
  const pipeline = new T.RenderPipeline(r,color.getTextureNode());
  await color.compileAsync(r);
  check(!rt.stats.active && rt.stats.pipelineSource===null && !rt.diagnostics,"compilation presented a frame");
  await draw(pipeline,"automatic");
  if (rt.available) {
    check(rt.stats.active && rt.stats.instances===3,"unrecognized post-processing view "+rt.stats.rasterReason);
    check(rt.stats.pipelineSource==="compileAsync","PassNode did not reuse the RT program "+rt.stats.pipelineSource);
  } else {
    check(rt.stats.rasterReason==="ray-query-unavailable","missed the automatic PassNode on raster hardware");
  }
  check(color.renderTarget.texture.userData.threeRTMainView===undefined,"modified application texture");
  color.renderTarget.texture.userData.threeRTMainView=false;
  await draw(pipeline,"optout");
  delete color.renderTarget.texture.userData.threeRTMainView;
  const beauty=pass(scene,cam);
  const config=mrt({output,normal:normalView});
  beauty.setMRT(config);
  const extra=beauty.getTextureNode("normal");
  const both=screenUV.x.lessThan(0.5).select(beauty.getTextureNode(),vec4(extra.xyz.mul(.5).add(.5),1));
  const multi = new T.RenderPipeline(r,both);
  await beauty.compileAsync(r);
  check(beauty.renderTarget.textures.length===2,"test did not bind the second attachment");
  rt.enabled=false;
  await draw(multi,"reference");
  rt.enabled=true;
  await draw(multi,"traced");
  check(beauty.getMRT()===config && beauty.renderTarget.textures.length===2,"lost MRT configuration");
  if (!rt.available) {
    check(!rt.stats.active && rt.stats.rasterReason==="ray-query-unavailable","MRT fallback "+rt.stats.rasterReason);
    await next();
    rt.dispose();color.dispose();beauty.dispose();pipeline.dispose();multi.dispose();
    console.log("raster pass node checks passed");
    __native.sys.exit(0);
    return;
  }
  check(rt.stats.active,"MRT "+rt.stats.rasterReason);
  await draw(multi,"steady");
  check(rt.stats.active && !rt.stats.blasBuilds && rt.stats.pipelineSource==="cache","rebuilt unchanged scene");
  const manual = new T.RenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType});
  const show = new T.RenderPipeline(r,texture(manual.texture));
  for (const name of ["first","next"]) {
    await next();
    r.setRenderTarget(manual);
    r.render(scene,cam);
    r.setRenderTarget(null);
    show.render();
    __native.sys.shot(__THREERT_SHOT_DIR__+"/pass-manual-"+name+".png");
  }
  check(manual.texture.userData.threeRTMainView===undefined,"manual target was mutated");
  await next();
  // Isolate RT specular using an emitter outside the camera's frustum.
  const mirror = new T.Scene();
  const lens = new T.OrthographicCamera(-3.2,3.2,2,-2,.1,20);
  lens.position.z=2;
  const pane = new T.Mesh(new T.PlaneGeometry(10,5),
    new T.MeshStandardNodeMaterial({metalness:1,roughness:.025}));
  const sign = new T.Mesh(new T.PlaneGeometry(2,2),
    new T.MeshBasicNodeMaterial({color:0xff1069,side:T.DoubleSide}));
  sign.position.set(-1.6,0,4);
  mirror.add(pane,sign);
  const one = pass(mirror,lens);
  const two = pass(mirror,lens);
  two.setMRT(mrt({output,normal:normalView}));
  const side = two.getTextureNode("normal");
  const single = new T.RenderPipeline(r,one.getTextureNode());
  const dual = new T.RenderPipeline(r,screenUV.x.lessThan(0.5).select(
    two.getTextureNode(),vec4(side.xyz.mul(.5).add(.5),1)));
  await draw(single,"mirror");
  await draw(dual,"mrt-mirror");
  check(rt.stats.active && rt.stats.instances===2,"MRT specular");
  rt.enabled=false;
  await draw(dual,"mrt-dark");
  rt.enabled=true;
  // A manually managed MRT can store the beauty output in a later slot.
  // Present that slot as a regular QuadMesh map with no fragmentNode.
  const target = new T.RenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType,count:2});
  target.texture.name="normal";
  target.textures[1]!.name="output";
  const reversed = mrt({normal:normalView,output});
  const mapMaterial = new T.MeshBasicNodeMaterial({map:target.textures[1]});
  const blit = new T.QuadMesh(mapMaterial);
  for (const name of ["first","next"]) {
    await next();
    r.setRenderTarget(target);
    r.setMRT(reversed);
    r.render(mirror,lens);
    check(r.getMRT()===reversed && r.getRenderTarget()===target,"manual MRT state lost");
    r.setMRT(null);
    r.setRenderTarget(null);
    blit.render(r);
    __native.sys.shot(__THREERT_SHOT_DIR__+"/pass-map-"+name+".png");
  }
  check(rt.stats.active && rt.stats.instances===2,"missed manual MRT beauty");
  // The material's node must drive both the ray distribution and the
  // final output while the app's own normal attachment stays unchanged.
  const width = uniform(.125);
  pane.material.roughness=1;
  pane.material.roughnessNode=width;
  pane.material.outputNode=vec4(0,0,0,1);
  pane.material.needsUpdate=true;
  await two.compileAsync(r);
  await draw(dual,"mrt-wet");
  check(rt.stats.reflectionGuide && rt.stats.active,"missing reflection inputs for a beauty MRT");
  width.value=1;
  await draw(dual,"mrt-dry");
  width.value=.125;
  await draw(dual,"mrt-wet-again");
  pane.material.roughnessNode=null;
  pane.material.outputNode=null;
  pane.material.roughness=.025;
  pane.material.needsUpdate=true;
  const hud = new T.Scene();
  const badge = new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshBasicMaterial({color:0x1866fe}));
  badge.position.x=1.6;
  hud.add(badge);
  r.setClearColor(0,0);
  const foreground = pass(hud,lens);
  const overlay = foreground.getTextureNode();
  const composite = new T.RenderPipeline(r,overlay.add(one.getTextureNode().mul(overlay.a.oneMinus())));
  await draw(composite,"overlay");
  check(rt.stats.active && rt.stats.instances===2,"foreground replaced the main view");
  rt.enabled=false;
  await draw(composite,"overlay-dark");
  await next();
  composite.dispose();foreground.dispose();target.dispose();mapMaterial.dispose();
  badge.geometry.dispose();badge.material.dispose();
  single.dispose();dual.dispose();one.dispose();two.dispose();
  rt.dispose();color.dispose();beauty.dispose();show.dispose();pipeline.dispose();multi.dispose();manual.dispose();
  console.log("pass node checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{ console.error(String(e),e.stack);__native.sys.exit(1); });
