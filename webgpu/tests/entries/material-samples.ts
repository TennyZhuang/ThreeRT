// Keep lighting, placement, the first 19 surface materials and the
// reference floor identical for class and parameter compatibility tests.
import * as T from "three/webgpu";
import { vec3 } from "three/tsl";

export async function materialSamples(name:string) {
  const renderer = new T.WebGPURenderer({antialias:false});
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  renderer.setSize(innerWidth,innerHeight);
  const scene = new T.Scene();
  scene.name = name;
  scene.background = new T.Color(0x131519);
  const camera = new T.PerspectiveCamera(35,innerWidth/innerHeight,.1,100);
  camera.position.set(0,1,14.5);
  camera.lookAt(0,.5,0);
  const sun = new T.DirectionalLight(0xffffff,1.5);
  sun.position.set(-3,4,6);
  sun.castShadow = true;
  scene.add(sun,new T.AmbientLight(0xffffff,.5));

  let index = 0;
  function add(o:T.Object3D, m:T.Material, label=m.type) {
    o.name = label;
    o.position.set((index%7-3)*1.75,3.8-Math.floor(index/7)*1.55,0);
    o.frustumCulled = false;
    scene.add(o);
    index++;
  }
  const sphere = new T.SphereGeometry(.64,18,12);
  function addSphere(m:T.Material, label=m.type) {
    const o = new T.Mesh(sphere,m);
    o.castShadow = o.receiveShadow = true;
    add(o,m,label);
  }
  const sss = new T.MeshSSSNodeMaterial();
  sss.thicknessColorNode = vec3(.4,.6,.8);
  for (const m of [
    new T.MeshBasicMaterial(), new T.MeshBasicNodeMaterial(),
    new T.MeshLambertMaterial(), new T.MeshLambertNodeMaterial(),
    new T.MeshStandardMaterial(), new T.MeshStandardNodeMaterial(),
    new T.MeshPhysicalMaterial(), new T.MeshPhysicalNodeMaterial(),
    new T.MeshPhongMaterial(), new T.MeshPhongNodeMaterial(),
    new T.MeshToonMaterial(), new T.MeshToonNodeMaterial(),
    new T.MeshMatcapMaterial(), new T.MeshMatcapNodeMaterial(),
    new T.MeshNormalMaterial(), new T.MeshNormalNodeMaterial(),
    new T.ShadowMaterial(), new T.ShadowNodeMaterial(), sss,
  ]) {
    addSphere(m);
  }

  async function render() {
    const floor = new T.Mesh(new T.PlaneGeometry(18,18),
      new T.MeshStandardMaterial({color:0xd9d9d9,metalness:.92,roughness:.04}));
    floor.name = "floor";
    floor.rotation.x = -Math.PI/2;
    floor.position.y = -3.25;
    floor.receiveShadow = true;
    scene.add(floor);
    await renderer.setAnimationLoop(()=>renderer.render(scene,camera));
  }
  return {add,addSphere,render};
}
