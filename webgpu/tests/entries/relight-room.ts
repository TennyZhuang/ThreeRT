// Portable acceptance scene. Only Three.js primitives, no application
// assets or lighting overrides. One light is outside the initial frustum,
// behind a divider. It can reach the neutral back wall via a red return.
import * as T from "three/webgpu";

export function setupRoomView(renderer: Pick<T.WebGPURenderer, "setSize" | "toneMapping" | "toneMappingExposure">,
                              camera: T.PerspectiveCamera) {
  renderer.setSize(innerWidth,innerHeight);
  renderer.toneMapping=T.AgXToneMapping;
  renderer.toneMappingExposure=1.19;
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
}

export function makeLightRoom() {
  const scene=new T.Scene();
  const camera=new T.PerspectiveCamera(40,16/9,0.06,60);
  const emitters=new T.Group();
  const geometry=new T.Group();
  scene.add(geometry,emitters);
  const satin=(color:number,roughness=0.8,metalness=0)=>new T.MeshStandardMaterial({color,roughness,metalness});
  const limestone=satin(0xdcd6ca),white=satin(0xe2e3e1),card=satin(0xde371c);
  const zinc=satin(0x46545c,0.34,0.56),baffle=satin(0x232d31,0.7);
  function solid(g:T.BufferGeometry,m:T.MeshStandardMaterial,x:number,y:number,z:number) {
    const mesh=new T.Mesh(g,m);
    mesh.position.set(x,y,z);
    mesh.receiveShadow=mesh.castShadow=true;
    geometry.add(mesh);
    return mesh;
  }
  function box(m:T.MeshStandardMaterial,x:number,y:number,z:number,w:number,h:number,d:number) {
    return solid(new T.BoxGeometry(w,h,d),m,x,y,z);
  }
  const sky=new T.DataTexture(new Uint8Array(64*32*4).fill(255),64,32);
  sky.mapping=T.EquirectangularReflectionMapping;
  sky.minFilter=sky.magFilter=T.LinearFilter;
  sky.needsUpdate=true;
  scene.environment=sky;
  scene.environmentIntensity=0.045;
  scene.background=new T.Color(0x17232e);
  // Open-sided gallery, a flush stone plinth and a panel reflecting a
  // hidden orange source. A separate black door closes the light path.
  const floor=satin(0x71848b,0.17,0.26);
  box(floor,0,-0.08,1,10,0.16,10);
  box(white,0,1.74,-3.06,9.55,3.48,0.12);
  box(limestone,0,3.56,-0.18,9.55,0.16,5.9);
  box(card,-4.04,1.72,0,0.16,3.44,5.95);
  box(baffle,-1.39,1.74,1.535,0.12,3.48,5.16);
  const shutter=box(baffle,-1.39,1.74,-2.04,0.116,3.48,2.1);
  // Open the shutter by moving it into a pocket in the ceiling.
  shutter.position.y+=3.54;
  box(zinc,2.74,1.74,-0.92,0.21,3.48,2.2);
  box(limestone,1.50,0.19,-0.98,1.90,0.38,1.24);
  solid(new T.SphereGeometry(0.52,48,32),satin(0xd6dee2,0.087,0.97),1.79,0.90,-1.05);
  solid(new T.SphereGeometry(0.31,36,24),satin(0xc59056,0.38,0.98),0.99,0.69,-0.85);
  for (let j=0;j<12;j++) box(zinc,3.28+0.12*j,1.74,-1.7,0.045,3.48,0.6);
  const luminaires:T.PointLight[]=[];
  function bulb(x:number,y:number,z:number,color:number,range:number) {
    const light=new T.PointLight(color,0,range,2);
    light.position.set(x,y,z);
    light.castShadow=true;
    light.shadow.autoUpdate=false;
    light.userData.radius=0.052;
    luminaires.push(light);
    emitters.add(light);
    return light;
  }
  // Lamp order cannot determine which sources get primary visibility.
  for(let i=0;i<8;i++) bulb(50+i,2,-10,0xffffff,3).intensity=500;
  const key=bulb(-3.12,1.95,2.59,0xffefcc,9);
  const points=Array.from({length:7},(_,i)=>{
    const x=0.75+(i%4-1.5)*1.12, z=i<4?-2.12:0.95;
    const lamp=bulb(x,3.20,z,i%2?0xffc787:0x96ccff,6);
    box(zinc,x,3.395,z,0.27,0.166,0.27);
    return lamp;
  });
  const token=box(satin(0x4e756c,0.41),0.9,0.74,1.42,0.54,1.48,0.36);
  function look(phase=0) {
    camera.position.set(0.17+0.48*phase,1.40,5.37);
    camera.lookAt(0.17-4.5*phase,1.32,-1.36+phase*2.85);
    camera.updateMatrixWorld();
  }
  look();
  function project() { return key.position.clone().project(camera); }
  const sample = new T.Vector3(-0.17,1.33,-2.999);
  const directBlocked = () => {
    scene.updateMatrixWorld(true);
    const v=key.position.clone().sub(sample);
    const ray=new T.Raycaster(sample,v.clone().normalize(),0.001,v.length()-0.001);
    return ray.intersectObject(geometry,true).length>0;
  };
  const state=(step:number,t:number)=>{
    key.intensity=step===0||step===9?0:235;
    shutter.position.y=1.74+3.54*(step===2 ? 1-t : step===3 ? t : 1);
    for(const [i,light] of points.entries()) light.intensity=step>=4 && step<=8 ? (i%2?5.8:7.9):0;
    token.position.x=step===5 ? 0.9-1.2*t : step===6 ? -0.3+1.2*t : 0.9;
    const turn=step===7?t:step===8?1-t:0;
    look(turn);
    floor.roughness=step===6 ? 0.17+0.56*t : 0.17;
  };
  return {scene,camera,emitters,points,key,state,project,directBlocked,shutter,token,luminaires};
}
