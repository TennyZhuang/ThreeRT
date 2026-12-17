// The porcelain horse is the CC0 scan from showcase/museum. Keep glTF's
// materials and maps. This sample bundles the GLB so it runs without a server.
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import horse from "../../../showcase/museum/assets/horse_statue_01_1k.glb";
import { Batch, cylinder, lit, metal, sun, type Demo } from "./kit.ts";

async function sculpture() {
  const { scene } = await new GLTFLoader().parseAsync(horse.buffer, "");
  scene.traverse(o => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = o.receiveShadow = true;
      if (!o.material.map || !o.material.normalMap) throw new Error("Missing horse texture");
    }
  });
  scene.scale.setScalar(13.5);
  scene.position.y = 0.84;
  scene.rotation.y = -0.36;
  return scene;
}

export async function gallery(): Promise<Demo> {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(37, window.innerWidth/window.innerHeight, 0.07, 80);
  scene.background = new THREE.Color(0xffecd4);
  scene.add(await sculpture());
  const build = new Batch();
  const stone = metal(0xcdb99b, 0.66, 0.015);
  const floor = metal(0x464138, 0.074, 0.19);
  const brass = metal(0xffb755, 0.165, 0.84);
  const black = metal(0x172224, 0.22, 0.44);
  const wall = metal(0x124047, 0.54, 0.07);
  const copper = metal(0xbd552b, 0.44, 0.16);
  const glow = lit(0xffbf70, 2.75);
  const pane = lit(0xffedcc, 1.36);

  // A low circular dais, brass inlay and fluted dark stone drum.
  build.box(floor,[0,-0.12,0],[24,0.24,24]);
  const disc = (m: THREE.Material, r: number, y: number, h: number) =>
    build.add(cylinder, m, [0,y,0],[r,h,r]);
  disc(black,2.15,0.075,0.15);
  disc(brass,2.11,0.16,0.03);
  disc(stone,2.06,0.195,0.06);
  disc(black,1.23,0.47,0.5);
  for (let i=0; i<84; i++) {
    const a = i * Math.PI / 42;
    build.box(black,[1.24*Math.sin(a),0.47,1.24*Math.cos(a)],[0.046,0.45,0.063],[0,a,0]);
  }
  disc(brass,1.31,0.699,0.053);
  disc(black,1.36,0.765,0.08);
  disc(brass,1.34,0.813,0.02);
  disc(black,1.325,0.831,0.018);
  const ring = new THREE.TorusGeometry(1, 0.006, 8, 144);
  build.add(ring, brass, [0,0.003,0],[2.73,2.73,1],[Math.PI/2,0,0]);
  build.add(ring, brass, [0,0.003,0],[2.83,2.83,1],[Math.PI/2,0,0]);

  // A circular recess on the teal gallery wall. The slats on the left
  // cast moving sun patches across it as the light direction changes.
  build.box(wall,[0,3.9,-4.45],[17,8,0.35]);
  for (let i=-18; i<=18; i++) {
    build.box(black,[i*0.38,3.9,-4.26],[0.018,8,0.02]);
    build.box(brass,[i*0.38,3.9,-4.24],[0.006,8,0.017]);
  }
  function medallion(m: THREE.Material, r: number, z: number, depth: number) {
    build.add(cylinder,m,[0,2.85,z],[r,depth,r],[Math.PI/2,0,0]);
  }
  medallion(brass,2.84,-4.17,0.09);
  medallion(black,2.78,-4.1,0.08);
  medallion(glow,2.64,-4.04,0.04);
  medallion(copper,2.53,-3.99,0.07);
  build.add(ring,brass,[0,2.85,-3.945],[2.32,2.32,1]);
  build.add(ring,brass,[0,2.85,-3.944],[2.28,2.28,1]);

  for(const s of [-1,1]) {
    build.box(stone,[4.7*s,3.7,-3.85],[2.4,7.5,0.85]);
    build.box(black,[3.39*s,3.7,-3.97],[0.19,7.5,0.61]);
    build.box(brass,[3.39*s,3.7,-3.64],[0.015,7.5,0.08]);
    for(let i=0;i<8;i++) {
      build.box(copper,[s*4.06,3.65,-3.21+i*0.13],[0.38,7.3,0.061]);
      build.box(brass,[s*3.855,3.65,-3.21+i*0.13],[0.038,7.3,0.031]);
    }
    for(let i=0;i<7;i++) {
      const z=i*1.52-2.05;
      build.box(stone,[s*5.18,3.46,z],[0.88,7,0.34]);
      build.box(brass,[s*4.73,3.46,z],[0.025,7,0.047]);
      build.box(black,[s*5.07,0.22,z+0.74],[0.63,0.44,1.23]);
      build.box(brass,[s*5.07,0.46,z+0.74],[0.64,0.04,1.24]);
      build.box(pane,[s*5.62,3.45,z+0.74],[0.05,6,1.28]);
    }
  }
  build.build(scene);
  const key = sun(scene,0xffddad,5.8,[-14,10,8]);
  const rim = sun(scene,0xc2e6ff,1.05,[12,9,-2]);
  scene.add(new THREE.HemisphereLight(0xc1d6ff,0xa3a0b4,0.44));
  const spot = new THREE.SpotLight(0xffefd7,21,11,0.52,0.66,2);
  spot.position.set(1.4,5.5,2.8);
  spot.target.position.set(0,2.3,0);
  spot.castShadow = true;
  spot.shadow.normalBias = 0.008;
  scene.add(spot,spot.target);
  return {
    scene,camera,exposure:0.89,bloom:0.16,aoRadius:1.12,lightRadius:0.015,duration:12,still:0.54,
    update(t) {
      const a = t*Math.PI/6;
      const orbit = Math.sin(a)*0.32;
      const dist = 7.75+0.62*Math.cos(a);
      camera.position.set(dist*Math.sin(orbit), 2.2+0.85*Math.cos(a),dist*Math.cos(orbit));
      camera.lookAt(0,1.93+0.22*Math.cos(a),0);
      key.position.z = 8+4.6*Math.cos(a+1.2);
      rim.position.z = -2+2*Math.sin(a);
    },
  };
}
