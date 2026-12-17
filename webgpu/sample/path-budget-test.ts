// Separate path budgets. Both stacks are entirely behind the camera.
// The right stack has six glass interfaces, the left six alpha sheets.
import * as T from "three/webgpu";
import { createHybridPass } from "@threert/three/hybrid";
declare const __threertGpuCanvas: HTMLCanvasElement;
declare const __THREERT_SHOT_DIR__: string;
declare const __native: {sys:{shot(path:string):void;exit(code:number):void}};
const next=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));

async function main(){
  const r=new T.WebGPURenderer({canvas:__threertGpuCanvas,antialias:false});
  r.setSize(innerWidth,innerHeight,false);
  await r.init();
  const camera=new T.OrthographicCamera(-3.2,3.2,2,-2,.1,20);
  camera.position.z=2;
  const scene=new T.Scene();
  const mirror=new T.Mesh(new T.PlaneGeometry(7,5),new T.MeshStandardMaterial({metalness:1,roughness:.02}));
  const background=new T.Mesh(new T.PlaneGeometry(7,5),new T.MeshBasicMaterial({color:0x0066ff,side:T.DoubleSide}));
  background.position.z=9;
  scene.add(mirror,background);
  const quad=new T.PlaneGeometry(3,3.6);
  const sheet=new T.MeshBasicMaterial({color:0xff0000,transparent:true,opacity:.24,depthWrite:false,side:T.DoubleSide});
  const glass=new T.MeshPhysicalMaterial({transmission:1,roughness:0,ior:1.2,thickness:.3,attenuationColor:new T.Color(.9,.65,.22),
    attenuationDistance:1,side:T.DoubleSide});
  for(let i=0;i<6;i++){
    const foil=new T.Mesh(quad,sheet);
    foil.position.set(-1.6,0,3+.7*i);
    const pane=new T.Mesh(quad,glass);
    pane.position.set(1.6,0,3+.7*i);
    if(!(i%2))pane.rotation.y=Math.PI;
    scene.add(foil,pane);
  }
  for(const [a,b,dispersion] of [[1,2,0],[6,2,0],[6,6,0],[12,12,0],[1,6,0],[6,6,1]]){
    if(dispersion){
      glass.dispersion=1;
      glass.needsUpdate=true;
      sheet.opacity=1;
    }
    const pass=createHybridPass(r,{aoSamples:0,reflectionSamples:1,denoiser:"off",reflectionMode:"hardware",
      maxTransparentLayers:a,maxTransmissionCrossings:b,reflectionCounters:true});
    await next();
    pass.render(scene,camera);
    if(pass.stats.transparentGroups!==6 || pass.stats.instances!==14 || pass.stats.skippedMeshes)throw Error(JSON.stringify(pass.stats));
    const c=await pass.readReflectionCounters();
    if(!c || !c.rays || c.hardwareQueries!==c.rays || c.rays>pass.stats.rayWidth*pass.stats.rayHeight ||
      c.pathQueries!==c.hardwareQueries+c.spectralRays+c.transparentLayers+c.transmissionCrossings-c.attenuatedStops ||
      c.reflectedSegments!==0 || !c.transparentLayers || !c.transmissionCrossings ||
      c.transparentLayers>c.rays*a || c.transmissionCrossings>(c.rays+c.spectralRays)*b ||
      (dispersion ? !(c.spectralRays && c.attenuatedStops) : c.spectralRays || c.attenuatedStops))
      throw Error("path counter mismatch "+JSON.stringify(c));
    console.log("path counts",a,b,dispersion,JSON.stringify(c));
    if(!dispersion)__native.sys.shot(__THREERT_SHOT_DIR__+"/budget-"+a+"-"+b+".png");
    await next();
    pass.dispose();
  }
  r.dispose();
  console.log("path budget checks passed");
  __native.sys.exit(0);
}
main().catch(e=>{console.error(String(e),e.stack);__native.sys.exit(1)});
