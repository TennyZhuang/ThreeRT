// An original anti-gravity racer. Geometry, controls and animation use
// three/webgpu only. The scene has no knowledge of the ray-query pass.
import * as THREE from "three/webgpu";
import { Batch, cylinder, lit, metal, sun, type Demo, type Vec } from "./kit.ts";

// Cross sections along the longitudinal axis. Preserve the hard edges
// between the ceramic panels and bevels of the hull.
type Section = [z: number, y: number, w: number, h: number, x?: number];
function hull(...sections: Section[]) {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (const [z, y, w, h, x = 0] of sections) {
    const i = vertices.length / 3;
    for (const [dx, dy] of [[0.65, 1], [-0.65, 1], [-1, 0.15], [-0.82, -0.65], [-0.48, -1], [0.48, -1], [0.82, -0.65], [1, 0.15]]) {
      vertices.push(x + dx * w, y + dy * h, z);
    }
    if (i) for (let j = 0; j < 8; j++) {
      const a = i + j, b = i + (j + 1) % 8;
      indices.push(a - 8, b - 8, a, a, b - 8, b);
    }
  }
  const end = vertices.length / 3 - 8;
  for (let j = 1; j < 7; j++) indices.push(0, j + 1, j, end, end + j, end + j + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.setIndex(indices);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

function racer(scene: THREE.Scene) {
  const b = new Batch();
  const ivory = metal(0xe2e6eb, 0.22, 0.43);
  const orange = metal(0xff5216, 0.24, 0.32);
  const black = metal(0x181929, 0.23, 0.65);
  const silver = metal(0x95afc1, 0.18, 0.78);
  const canopy = metal(0x263653, 0.055, 0.89);
  const exhaust = lit(0x28cfff, 9);
  const core = lit(0xe5fbff, 5);
  const stop = lit(0xff2707, 8);
  const unit: Vec = [1,1,1];
  const zero: Vec = [0,0,0];
  b.add(hull([-2.35,-0.02,0.08,0.04], [-1.25,0.02,0.33,0.12], [0.44,0.07,0.56,0.26], [1.28,0.05,0.34,0.18]), ivory, zero, unit);
  b.add(hull([-2.2,-0.1,0.09,0.03], [-0.6,-0.1,0.4,0.13], [0.6,-0.05,0.59,0.25], [1.41,0,0.45,0.19]), black, zero, unit);
  b.add(hull([-1.4,0.11,0.1,0.03], [-0.55,0.24,0.28,0.18], [0.12,0.28,0.31,0.21], [0.6,0.26,0.22,0.07]), canopy, zero, unit);
  b.add(hull([0.13,0.37,0.20,0.06], [0.45,0.31,0.33,0.14], [1.37,0.15,0.245,0.08]), orange, zero, unit);
  for (let i = 0; i < 6; i++) b.box(black, [0,0.422-i*0.031,0.565+i*0.13], [0.37-i*0.023,0.03,0.064], [0.215,0,0]);
  b.box(stop, [0,0.08,1.419], [0.61,0.04,0.02]);
  for (const s of [-1,1]) {
    // Lateral nacelle, swept foil and rudder.
    b.add(hull([-1.56,0.02,0.09,0.045,0.67*s], [-0.45,0.08,0.23,0.14,0.85*s], [0.82,0.03,0.36,0.29,1.04*s], [1.34,0.05,0.32,0.26,1.07*s]), ivory, zero, unit);
    b.add(hull([-1.6,0.045,0.075,0.035,0.68*s], [-0.7,0.12,0.11,0.095,0.8*s], [0.58,0.22,0.13,0.095,1.02*s], [1.26,0.215,0.07,0.12,1.07*s]), orange, zero, unit);
    b.add(hull([-1.1,-0.04,0.08,0.04,0.32*s], [0.22,0,0.52,0.12,0.71*s], [1.21,0.11,0.62,0.08,1.05*s], [1.55,0.18,0.05,0.04,1.76*s]), black, zero, unit);
    b.add(hull([-0.31,0.05,0.04,0.02,1.05*s], [0.95,0.21,0.07,0.17,1.45*s], [1.62,0.35,0.035,0.29,1.68*s]), orange, zero, unit);
    b.box(stop, [1.68*s,0.34,1.628], [0.035,0.46,0.012]);
    b.box(core, [1.39*s,0.225,0.75], [0.03,0.045,1.27], [-0.14,0.305*s,0]);
    b.box(black, [0.57*s,0.02,0.72], [0.14,0.17,1.2]);
    b.box(stop, [0.57*s,0.05,1.33], [0.14,0.06,0.02]);
    const ring = (m: THREE.Material, z: number, r: number, depth: number) =>
      b.add(cylinder, m, [1.065*s,0.032,z], [r,depth,r], [Math.PI/2,0,0]);
    ring(black, 1.36, 0.287, 0.22);
    ring(silver, 1.47, 0.261, 0.12);
    ring(exhaust, 1.515, 0.224, 0.09);
    ring(black, 1.55, 0.17, 0.062);
    ring(core, 1.588, 0.118, 0.024);
    ring(exhaust, 1.608, 0.076, 0.03);
    for (let i = 0; i < 9; i++) {
      const a = i * Math.PI * 2 / 9;
      b.box(silver, [1.065*s+Math.sin(a)*0.195,0.032+Math.cos(a)*0.195,1.56], [0.013,0.07,0.018], [0,0,-a]);
    }
    for (let i = 0; i < 3; i++) b.box(black, [1.25*s,0.302,0.81+i*0.116], [0.121,0.028,0.054], [0,0,-0.33*s]);
  }
  return { ship: b.build(scene), exhaust };
}

export function circuit(merged = false): Demo {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x11102d);
  scene.fog = new THREE.FogExp2(0x201835, 0.023);
  const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.08, 125);
  const { ship, exhaust } = racer(scene);
  const steel = metal(0x202437, 0.34, 0.43);
  const edge = metal(0x636877, 0.28, 0.57);
  const dark = metal(0x0f111c, 0.43, 0.15);
  const road = metal(0x272941, 0.036, 0.43);
  const ice = lit(0x0ddcff, 3.2);
  const pink = lit(0xff1958, 4);
  const amber = lit(0xff7620, 4.5);
  const white = lit(0xc5f4ff, 5.3);
  const terrain = new Batch();
  terrain.box(road, [0,-0.16,-26], [13,0.32,86]);
  for (const s of [-1,1]) {
    terrain.box(steel, [s*6.17,0.58,-26], [0.4,1.15,88]);
    terrain.box(edge, [s*5.99,0.54,-26], [0.15,0.25,88]);
    terrain.box(s < 0 ? ice : pink, [s*5.9,0.65,-26], [0.05,0.046,88]);
    terrain.box(steel, [s*5.8,0.086,-26], [0.3,0.18,88]);
    terrain.box(dark, [s*3.95,0,-26], [0.09,0.009,88]);
    terrain.box(edge, [s*3.85,0,-26], [0.026,0.009,88]);
    terrain.box(steel, [s*7.32,3,-26], [0.36,8,88]);
  }
  terrain.build(scene, merged);

  const course = new Batch();
  const stride = 9;
  for (let i = -1; i <= 8; i++) {
    const z = -i * stride;
    const alternate = i % 2 === 0;
    const gate = alternate ? ice : pink;
    for (const s of [-1, 1]) {
      const side = s === -1 ? ice : pink;
      course.box(steel, [s*5.85,2.17,z], [0.46,4.86,0.9], [0,0,s*0.21]);
      course.box(steel, [s*4.32,5.11,z], [0.58,3.35,0.9], [0,0,s*0.96]);
      course.box(steel, [s*1.55,6.06,z], [3.22,0.57,0.9]);
      course.box(gate, [s*5.59,2.14,z+0.44], [0.109,4.27,0.094], [0,0,s*0.21]);
      course.box(gate, [s*4.17,4.86,z+0.44], [0.11,3.23,0.094], [0,0,s*0.96]);
      course.box(gate, [s*1.44,5.74,z+0.44], [2.98,0.107,0.094]);
      course.box(side,[s*6.62,2.1,z-4.5],[0.06,0.28,5.4]);
      course.box(white,[s*5.58,1.18,z+0.5],[0.15,0.09,0.17]);
      for (let j = 0; j < 4; j++) {
        course.box(edge,[s*6.94,3.38,z-1.5-j*1.7],[0.35,5.5,0.3],[0.33,0,0]);
        course.box(side,[s*6.73,3.7,z-1.6-j*1.7],[0.1,2.1,0.078],[0.33,0,0]);
        course.box(edge,[s*4.91,0.007,z-1.1-j*0.45],[0.68,0.012,0.24],[0,s*0.55,0]);
      }
      course.box(white, [s*3.85,0.009,z-3.1], [0.07,0.015,1.3]);
      course.box(alternate ? amber : side,[s*5.47,0.01,z-4.0],[0.17,0.016,6.5]);
      course.box(dark, [s*2.59,-0.009,z-2], [5.2,0.022,0.031]);
    }
    course.box(steel,[0,5.74,z+0.42],[1.09,0.34,0.19]);
    for(let j=-1;j<=1;j++) course.box(white,[j*0.29,5.7,z+0.53],[0.16,0.072,0.035]);
  }
  const tunnel = course.build(scene, merged);
  const key = sun(scene, 0xe7eaff, 2.1, [0.3, 18, 4]);
  const rim = sun(scene, 0xff3971, 2.8, [5, 6, -8]);
  scene.add(new THREE.HemisphereLight(0xa6beff,0x6543ad,0.69));
  const fill = new THREE.PointLight(0x18bfff, 18, 6, 2);
  scene.add(fill);
  let travelled = 0, shift = 0, boost = 0;
  return {
    scene, camera, exposure: 1.03, bloom: 0.23, aoRadius: 0.84, lightRadius: 0.072, duration: 6, still: 0.41,
    update(t, dt, keys) {
      const phase = t * Math.PI / 3;
      const steer = Number(!!(keys & 2)) - Number(!!(keys & 1));
      const k = 1 - Math.exp(-dt * 5.2);
      shift += (steer * 2.35 - shift) * k;
      boost += (Number(!!(keys & 4)) - boost) * k;
      travelled += dt * boost * 17;
      tunnel.position.z = (t * 18 + travelled) % (stride * 2);
      const sway = Math.sin(phase);
      const x = 0.9 * sway + shift;
      ship.position.set(x,0.69+0.045*Math.sin(phase*4),0);
      ship.rotation.set(0.024*Math.cos(phase*3), -0.087*Math.cos(phase)-0.055*shift,-0.12*Math.cos(phase)-0.104*shift);
      key.position.x = x;
      rim.position.x = 5 + 1.5 * sway;
      fill.position.set(x-2.35,2.2,0.8);
      exhaust.color.set(0x28cfff).multiplyScalar(8.5 + boost * 12 + Math.sin(phase*16));
      camera.fov = 48 + boost * 8;
      camera.updateProjectionMatrix();
      camera.position.set(0.48*x+2.71*Math.cos(phase),2.14+0.72*Math.sin(phase*2),4.96-0.33*Math.cos(phase*2));
      camera.lookAt(0.78*x,0.95,-1.17);
      camera.rotateZ(0.023*Math.cos(phase)+shift*0.016);
    },
  };
}
