// The camera looks away from the caster. Move its projection, the
// receiver's sample point and the original geometry independently.
import * as T from "three/webgpu";
import { builtinShadowContext, context, float, Fn, lights, positionGeometry, positionWorld, uniform, vec3, vec4 } from "three/tsl";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{exit(code:number):void;shot(path:string):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
function check(ok: unknown, reason:string) { if(!ok)throw Error(reason); }
async function main(){
  const renderer=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  renderer.setSize(innerWidth,innerHeight,false);
  await renderer.init();
  const camera=new T.OrthographicCamera(-3.2,3.2,2,-2,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  const sun=new T.DirectionalLight(0xffffff,2.2);
  sun.castShadow=true;
  sun.position.set(0,0,9);
  const neutral=new T.MeshStandardNodeMaterial({color:0xffffff,roughness:1});
  const receiver=new T.Mesh(new T.PlaneGeometry(10,5),neutral);
  receiver.receiveShadow=true;
  receiver.name="receiver";
  const material=()=>new T.MeshBasicNodeMaterial({color:0xff1069,side:T.DoubleSide});
  const plain=material();
  const shifted=material();
  const shift=uniform(1.25);
  shifted.castShadowPositionNode=positionGeometry.add(vec3(shift,0,0));
  const castWorld=material();
  castWorld.castShadowPositionNode=positionWorld;
  const caster=new T.Mesh(new T.PlaneGeometry(1.6,2.4),plain);
  caster.position.z=4;
  caster.castShadow=true;
  caster.name="caster";
  scene.add(receiver,caster,sun);
  const pass=createHybridPass(renderer,{shadows:true,aoSamples:0,shadowSamples:1,
    lightRadius:0,denoiser:"off",diagnostics:true});
  const draw=async (name:string,mat=plain,x=0,dest=neutral)=>{
    await next();
    caster.position.x=x;caster.material=mat;receiver.material=dest;
    pass.render(scene,camera);
    const s=pass.stats;
    check(s.active && !s.skippedMeshes && !s.partialMaterials && !s.fallbackMaterials,
      name+" "+JSON.stringify([s,pass.diagnostics]));
    __native.sys.shot(__THREERT_SHOT_DIR__+"/shadow-"+name+".png");
  };
  await draw("base");
  const application = renderer.contextNode;
  // A quality change often marks the whole scene dirty. The left receiver
  // uses ray queries. On the right only the transparent overlay needs the
  // application's shadow map. Toggle both ways, including while hidden.
  const overlay = new T.Mesh(new T.PlaneGeometry(3.2, 4), new T.MeshStandardNodeMaterial({
    transparent: true, opacity: 0.95, roughness: 1,
  }));
  overlay.position.set(1.6, 0, 0.1);
  overlay.receiveShadow = true;
  let rebuilds = 0;
  const debug = renderer.debug.onNodeBuilderCreated;
  renderer.debug.onNodeBuilderCreated = builder => {
    if (builder.object === receiver) rebuilds++;
  };
  const toggle = async (enabled: boolean, name?: string) => {
    await next();
    renderer.shadowMap.enabled = enabled;
    neutral.needsUpdate = overlay.material.needsUpdate = plain.needsUpdate = true;
    pass.render(scene, camera);
    check(pass.stats.active && renderer.contextNode === application && renderer.shadowMap.enabled === enabled,
      "shadow toggle leaked state");
    check(rebuilds === 0, "shadow toggle rebuilt traced receiver " + rebuilds);
    if (name) __native.sys.shot(__THREERT_SHOT_DIR__ + "/shadow-scope-" + name + ".png");
  };
  await toggle(true);
  scene.add(overlay);
  await toggle(false, "off");
  await toggle(true, "on");
  overlay.visible = false;
  await toggle(false);
  overlay.visible = true;
  await toggle(false, "return");
  // The receiver is now opaque, but its local light isn't in the ray mask.
  const local = sun.clone();
  local.updateMatrixWorld();
  overlay.material.transparent = false;
  overlay.material.opacity = 1;
  overlay.material.lightsNode = lights([local]);
  await toggle(false, "local-off");
  await toggle(true, "local-on");
  await toggle(false, "local-return");
  scene.remove(overlay);
  local.dispose();
  // Three also builds a lighting graph for its basic material. Its shadow
  // hook must not make an unrelated traced surface depend on shadow maps.
  const unlit = new T.Mesh(overlay.geometry, new T.MeshBasicNodeMaterial());
  unlit.receiveShadow = true;
  unlit.position.copy(overlay.position);
  scene.add(unlit);
  await toggle(true);
  await toggle(false);
  scene.remove(unlit);
  unlit.material.dispose();
  overlay.material.dispose();
  overlay.geometry.dispose();
  renderer.debug.onNodeBuilderCreated = debug;
  // Force a failure before the lighting pass, while the shadow override
  // is already active. A later regular draw must see the application state.
  const interrupted = new Error("interrupt normal pass");
  const render = renderer.render;
  let caught = false;
  renderer.render = () => { throw interrupted; };
  try {
    pass.render(scene, camera);
  } catch (error) {
    if (error !== interrupted) throw error;
    caught = true;
  } finally {
    renderer.render = render;
  }
  check(caught && !renderer.shadowMap.enabled && renderer.contextNode === application &&
    renderer.getRenderObjectFunction() === null && renderer.getRenderTarget() === null,
    "interrupted prepass leaked render state");
  const custom = builtinShadowContext(vec3(1,0.1,0.2),sun);
  renderer.contextNode=custom;
  await draw("tint");
  check(renderer.contextNode===custom,"custom shadow context leaked");
  renderer.contextNode=application;
  await draw("right",plain,1.25);
  await draw("left",plain,-1.25);
  await draw("cast",shifted);
  await draw("steady",shifted);
  check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt && !pass.stats.deformedVertices,"idle projection");
  shift.value=-1.25;
  await draw("cast-edited",shifted);
  check(pass.stats.deformedVertices===4,"changed projection");
  await draw("cast-world",castWorld,.625);
  const sample=new T.MeshStandardNodeMaterial({roughness:1});
  sample.receivedShadowPositionNode=positionWorld.add(vec3(shift,0,0));
  await draw("sample",plain,0,sample);
  shift.value=1.25;
  await draw("sample-edited",plain,0,sample);
  check(!pass.stats.blasBuilds && !pass.stats.tlasBuilt,"sample-only change rebuilt geometry");
  await draw("cancel",shifted,0,sample);
  await draw("reset");
  const bypass=new T.MeshStandardNodeMaterial({roughness:1});
  bypass.receivedShadowNode=Fn(()=>vec3(1));
  await draw("bypass",plain,0,bypass);
  caster.castShadow=false;
  const backdrop=new T.Mesh(new T.BoxGeometry(),new T.MeshBasicMaterial());
  backdrop.castShadow=true;backdrop.position.x=16;
  scene.add(backdrop);
  await draw("lit");
  scene.remove(backdrop);
  caster.castShadow=true;
  pass.dispose();

  // Separate the sun and the lamp by colour. Swap soft and hard edges on
  // the same light objects, then remove the overrides to test the fallback.
  receiver.material=neutral;
  sun.color.set(0xff0000);
  const lamp=new T.PointLight(0x00ff00,180);
  lamp.position.copy(sun.position);
  lamp.castShadow=true;
  scene.add(lamp);
  const disks=createHybridPass(renderer,{aoSamples:0,shadowSamples:32,lightRadius:0,denoiser:"off"});
  for (const soft of ["sun","lamp","none"]) {
    if (soft==="none") {
      delete sun.userData.angularDiameter;
      delete lamp.userData.radius;
    } else {
      sun.userData.angularDiameter=soft==="sun" ? 18 : 0;
      lamp.userData.radius=soft==="lamp" ? 1.6 : 0;
    }
    await next();
    disks.render(scene,camera);
    check(disks.stats.active && disks.stats.lights===2,"per-light disks");
    __native.sys.shot(__THREERT_SHOT_DIR__+"/shadow-disk-"+soft+".png");
  }
  disks.dispose();
  scene.remove(lamp);
  sun.color.set(0xffffff);

  // Shadow origin deltas and vertex motion occupy separate attachments
  // on the same receiver, including a temporal view without reflections.
  const moving=createHybridPass(renderer,{shadows:true,aoSamples:0,shadowSamples:1,
    lightRadius:0,denoiser:"temporal"});
  const drift=uniform(0);
  sample.positionNode=positionGeometry.add(vec3(drift,0,0));
  sample.needsUpdate=true;
  receiver.material=sample;
  caster.material=plain;
  await moving.compileAsync(scene,camera);
  for(let i=0;i<2;i++) {
    await next();
    drift.value=i*.25;
    moving.render(scene,camera);
    check(moving.stats.active && moving.stats.deformedVertices===4 && moving.stats.historyFrames===i+1,
      "combined motion and shadow origins "+JSON.stringify(moving.stats));
  }
  __native.sys.shot(__THREERT_SHOT_DIR__+"/shadow-motion.png");
  moving.dispose();

  sun.intensity=0;
  const reflected=createHybridPass(renderer,{shadows:true,aoSamples:0,reflectionSamples:1,
    lightRadius:0,denoiser:"off",diagnostics:true});
  receiver.material=new T.MeshStandardNodeMaterial({metalness:1,roughness:0.03});
  for(const [name,m] of [["plain",plain],["shifted",shifted]] as const){
    await next();
    caster.material=m;
    reflected.render(scene,camera);
    check(reflected.stats.active && reflected.stats.instances===(m===plain?2:3),"separate shadow geometry");
    __native.sys.shot(__THREERT_SHOT_DIR__+"/shadow-mirror-"+name+".png");
  }
  await next();
  const panel = new T.MeshStandardNodeMaterial({roughness:1,side:T.DoubleSide});
  const emitter = new T.Mesh(caster.geometry,panel);
  emitter.name="per-material";
  emitter.position.copy(caster.position);
  scene.remove(caster);
  scene.add(emitter);
  const red = new T.DirectionalLight(0xff0000,Math.PI);
  red.position.set(0,0,-1);
  const green = new T.AmbientLight(0x00ff00,Math.PI);
  const palette = lights([red]);
  panel.lightsNode=palette;
  const capture = async (name:string) => {
    await next();
    reflected.render(scene,camera);
    const s=reflected.stats;
    const row=reflected.diagnostics?.draws.find(d=>d.compiled.includes("lightsNode"));
    check(!!row && row.coverage==="full" && !s.fallbackMaterials && !s.partialMaterials,name+" "+JSON.stringify(reflected.diagnostics));
    __native.sys.shot(__THREERT_SHOT_DIR__+"/shadow-lights-"+name+".png");
  };
  await capture("red");
  await capture("static");
  check(!reflected.stats.materialUploadBytes,"static lighting upload");
  red.color.setHex(0x0000ff);
  await capture("blue");
  check(!reflected.stats.blasBuilds && !reflected.stats.tlasBuilt && reflected.stats.materialUploadBytes>0,"light-only update");
  palette.setLights([green]); panel.needsUpdate=true;
  await capture("green");
  palette.setLights([]); panel.needsUpdate=true;
  await capture("empty");
  palette.setLights([red,green]); panel.needsUpdate=true;
  await capture("both");
  const calls={ao:0,gi:0,output:0};
  const hooks = context({
    getAO(){calls.ao++;return float(1);},
    getGI(){calls.gi++;return vec3(0);},
    getOutput(input:T.Node<"vec4">){calls.output++;return input.mul(vec4(1,0,1,1));},
  });
  renderer.contextNode=hooks;
  await capture("hooks");
  check(calls.ao>0 && calls.gi>0 && calls.output>0 && renderer.contextNode===hooks,"lighting hooks "+JSON.stringify(calls));
  renderer.contextNode=application;
  palette.setLights([green]);
  panel.backdropNode=vec3(1,0,0);
  const amount=uniform(0.5);
  panel.backdropAlphaNode=amount;
  panel.needsUpdate=true;
  await capture("backdrop-half");
  amount.value=1;
  await capture("backdrop-red");
  amount.value=0;
  await capture("backdrop-zero");
  await next();
  reflected.dispose();
  console.log("shadow API checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
