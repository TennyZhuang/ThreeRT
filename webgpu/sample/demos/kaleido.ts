// Reuse the release schedule, glow changes and blast impulses of the
// repository's Kaleido game. Only spherical rigid bodies are needed here.
import * as THREE from "three/webgpu";
import { normalView, positionViewDirection, vec3 } from "three/tsl";
import { BODY, HALL, LOOK, PALETTE, Show, type Actuator, type Vec3 } from "../../../games/kaleido/sim.ts";
import { Batch, lit, metal, sun, type Demo } from "./kit.ts";

const count = 288;
const dt = 1 / 120;
const fixed: [number, number, number, number][] = [
  [0,1.34,-11.5,1.34], [3.48,0.83,-10,0.83], [-3.5,0.95,-15,0.95], [0.8,1.5,-20.8,1.5],
];

class Spheres implements Actuator {
  show = new Show(count);
  positions = new Float32Array(count * 3);
  velocities = new Float32Array(count * 3);
  glows = new Float32Array(count).fill(1);
  inverseMass = this.show.orbs.map(o => 1 / o.mass);
  radii = this.show.orbs.map(o => o.r);

  teleport(i: number, at: Vec3, velocity: Vec3) {
    this.positions.set(at, i*3);
    this.velocities.set(velocity, i*3);
  }

  impulse(i: number, x: number, y: number, z: number) {
    const s = this.inverseMass[i];
    this.velocities[i*3] += x*s;
    this.velocities[i*3+1] += y*s;
    this.velocities[i*3+2] += z*s;
  }

  glow(i: number, gain: number) { this.glows[i] = gain; }

  // Inelastic contact impulse and mass-weighted overlap correction. A negative
  // index represents a stationary sculpture of effectively infinite mass.
  contact(i: number, j: number, dx: number, dy: number, dz: number, radius: number) {
    const d2 = dx*dx+dy*dy+dz*dz;
    if (d2 >= radius*radius || d2 < 1e-12) return;
    const v = this.velocities, p = this.positions, d = Math.sqrt(d2);
    const a = this.inverseMass[i], b = j < 0 ? 0 : this.inverseMass[j];
    i *= 3; j *= 3;
    dx /= d; dy /= d; dz /= d;
    const relative = dx*v[i] + dy*v[i+1] + dz*v[i+2] -
      (j < 0 ? 0 : dx*v[j] + dy*v[j+1] + dz*v[j+2]);
    const change = -Math.min(0,relative) * (1 + BODY.restitution) / (a+b);
    const dist = (radius-d)/(a+b);
    p[i] += dx*dist*a; p[i+1] += dy*dist*a; p[i+2] += dz*dist*a;
    v[i] += dx*change*a; v[i+1] += dy*change*a; v[i+2] += dz*change*a;
    if (j >= 0) {
      p[j] -= dx*dist*b; p[j+1] -= dy*dist*b; p[j+2] -= dz*dist*b;
      v[j] -= dx*change*b; v[j+1] -= dy*change*b; v[j+2] -= dz*change*b;
    }
  }

  advance(time: number) {
    const { show, positions:p, velocities:v, radii:r } = this;
    while (show.t + dt/2 < time) {
      show.step(dt, () => p, this);
      const active = Math.min(show.released, count);
      for (let i=0; i<active; i++) {
        const k=i*3;
        v[k+1] -= 9.81*dt;
        for (let axis=0; axis<3; axis++) {
          v[k+axis] *= 1 - dt*BODY.linearDamping;
          p[k+axis] += dt*v[k+axis];
        }
        for (const [x,y,z,radius] of fixed) this.contact(i,-1,p[k]-x,p[k+1]-y,p[k+2]-z,r[i]+radius);
        for (let j=0; j<i; j++) {
          const dx = p[k]-p[3*j], span=r[i]+r[j];
          if (Math.abs(dx) < span) this.contact(i,j,dx,p[k+1]-p[3*j+1],p[k+2]-p[3*j+2],span);
        }
        if (p[k+1] < r[i]) {
          p[k+1] = r[i]; v[k+1] = Math.abs(v[k+1])*BODY.restitution;
          v[k] *= 0.994; v[k+2] *= 0.994;
        }
        if (p[k+1] > HALL.hy-r[i]) { p[k+1]=HALL.hy-r[i]; v[k+1]=-Math.abs(v[k+1])*0.5; }
        if (Math.abs(p[k]) > HALL.hx-r[i]) { p[k]=Math.sign(p[k])*(HALL.hx-r[i]); v[k]*=-0.55; }
        if (p[k+2] < HALL.z0+r[i]) { p[k+2]=HALL.z0+r[i]; v[k+2]=Math.abs(v[k+2])*0.55; }
        if (p[k+2] > -6-r[i]) { p[k+2]=-6-r[i]; v[k+2]=-Math.abs(v[k+2])*0.55; }
      }
    }
  }
}

export function kaleido(): Demo {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(49,window.innerWidth/window.innerHeight,0.07,62);
  scene.background = new THREE.Color(0x090c18);
  let sim = new Spheres();
  const stage = new Batch();
  const chrome = metal(LOOK.chrome.color,LOOK.chrome.roughness,0.98);
  const gold = metal(0xffaa3a,0.085,0.93);
  const floor = metal(0x272e48,LOOK.floor.roughness,0.47);
  const metalwork = metal(0x1b2031,0.27,0.52);
  const light = lit(0xa2c6ff,2.65);
  const warm = lit(0xff99a3,2.3);
  const mainSphere = new THREE.SphereGeometry(1,96,56);
  for (const [x,y,z,r] of fixed) stage.add(mainSphere,chrome,[x,y,z],[r,r,r]);
  stage.box(floor,[0,-0.1,-11],[16,0.2,34]);
  stage.box(metalwork,[0,4,-27.2],[16,8,0.3]);
  for (const sign of [-1,1]) {
    stage.box(metalwork,[sign*7.17,4,-12],[0.3,8,32]);
    for(let i=0;i<11;i++) {
      stage.box(metalwork,[sign*6.94,4,-4-i*2.2],[0.21,8,0.17]);
      stage.box(i%2 ? light : warm,[sign*6.82,4.2,-4-i*2.2],[0.05,4.35,0.046]);
    }
    for(let i=0;i<3;i++) stage.box(light,[sign*(1.1+1.25*i),7.98,-14],[0.2,0.02,23]);
  }
  const hoop = new THREE.TorusGeometry(1,0.008,10,120);
  for(let i=0;i<3;i++) stage.add(hoop, i===1 ? warm : light,[0,3.15,-26.7],[2.35+i*0.42,2.35+i*0.42,1]);
  stage.build(scene);
  scene.add(new THREE.HemisphereLight(0xbed9ff,0x342144,0.52));
  sun(scene,0xf1f5ff,1.8,[-3,18,3]);
  const ball = new THREE.SphereGeometry(1,24,16);
  const pearl = new THREE.MeshBasicNodeMaterial();
  const facing = normalView.dot(positionViewDirection).saturate();
  pearl.colorNode = vec3(facing.pow(2.5).mul(1.65).add(0.12));
  const bulbs = new THREE.InstancedMesh(ball,pearl,count);
  const mirrors = new THREE.InstancedMesh(ball,chrome,count);
  const coins = new THREE.InstancedMesh(ball,gold,count);
  for(const group of [bulbs,mirrors,coins]){
    group.frustumCulled = false;
    group.castShadow = group.receiveShadow = group !== bulbs;
    scene.add(group);
  }
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const palette = PALETTE.map(c=>new THREE.Color(c));
  return {
    scene,camera,reflectionBounces:2,exposure:0.88,bloom:0.35,aoRadius:0.92,lightRadius:0.09,duration:7.8,still:3.93,
    update(t) {
      // Begin the preview mid-pour. Offline and interactive playback advance
      // the same fixed simulation, independently of render frame rate.
      const time = t + 1.65;
      if (time + dt < sim.show.t) sim = new Spheres();
      sim.advance(time);
      bulbs.count = mirrors.count = coins.count = 0;
      for(let i=0;i<Math.min(count,sim.show.released);i++) {
        const orb=sim.show.orbs[i], r=orb.r;
        const group = orb.kind === "glow" ? bulbs : orb.kind === "chrome" ? mirrors : coins;
        matrix.makeScale(r,r,r).setPosition(sim.positions[i*3],sim.positions[i*3+1],sim.positions[i*3+2]);
        group.setMatrixAt(group.count,matrix);
        if(group===bulbs) group.setColorAt(group.count,color.copy(palette[orb.team]).multiplyScalar(2.1*orb.gain*sim.glows[i]));
        group.count++;
      }
      for(const group of [bulbs,mirrors,coins]) group.instanceMatrix.needsUpdate = true;
      bulbs.instanceColor!.needsUpdate = true;
      camera.position.set(1.7*Math.sin(0.56*t),1.52+0.6*Math.cos(0.82*t),-4.55-0.62*Math.cos(t*0.66));
      camera.lookAt(-0.42+0.7*Math.sin(0.63*t-1.8),1.32,-11.6);
    },
  };
}
