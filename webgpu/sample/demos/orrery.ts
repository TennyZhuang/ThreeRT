// A clockwork solar observatory. All textures are generated once at load time.
// The spinning instrument uses rigid subassemblies so an orbit only changes
// the instance transforms. Both the primary and reflected views see the same
// sun, enamel, crystal spheres, engraved brass rings and night sky.
import * as THREE from "three/webgpu";
import { Batch, cylinder, lit, metal, sun, type Demo, type Vec } from "./kit.ts";

const tau = Math.PI * 2;
const { sin, cos } = Math;

function surface(sky: boolean) {
  const w = sky ? 1536 : 512, h = w / 2;
  const pixels = new Uint8Array(w * h * 4);
  let state = 43991;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const lattice = Float32Array.from({ length: 65536 }, random);
  const at = (i: number, j: number) => lattice[(i & 255) + ((j & 255) << 8)];
  const mix = (a: number, b: number, t: number) => a + (b-a)*t*t*(3-2*t);
  const noise = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    return mix(mix(at(i,j),at(i+1,j),x-i), mix(at(i,j+1),at(i+1,j+1),x-i), y-j);
  };
  function clouds(x: number, y: number) {
    let z = 0;
    for (let k = 1; k < 64; k *= 2) z += (noise(x*k,y*k) - 0.5)/k;
    return z;
  }
  const byte = (x: number) => Math.max(0, Math.min(255, x));
  for (let j=0; j<h; j++) {
    const v = j/h, lat = Math.PI*(v-0.5);
    for (let i=0; i<w; i++) {
      const u = i/w, offset = 4*(w*j+i);
      let r: number, g: number, b: number;
      if (sky) {
        const x = (u-0.5)*2, y = v-0.46-x*0.28;
        const band = Math.exp(-25*y*y);
        const m = clouds(u*15, v*11);
        const veil = band * Math.max(0, 0.6 + clouds(u*18+m, v*9+2*m));
        const star = random() > 0.995 ? random()**4 * 178 : 0;
        r = 1 + 9*veil + star;
        g = 3 + 24*veil + star;
        b = 7 + 49*veil + star;
      } else {
        const x = cos(lat)*sin(tau*u), y = cos(lat)*cos(tau*u), z = sin(lat);
        const a = clouds(5*x+2*y, z*7-3*y);
        const c = clouds(10*x+5*y+3*a, z*13-8*y+a);
        const flame = 0.5+0.5*sin(z*45 + 7*x+20*a+10*c);
        const f = Math.max(0, Math.min(1, 0.41+0.52*a + 0.41*c + 0.23*flame));
        r = 36 + 245*f;
        g = 4 + 193*f**2;
        b = 1 + 98*f**4;
      }
      pixels.set([byte(r),byte(g),byte(b),255], offset);
    }
  }
  const t = new THREE.DataTexture(pixels, w,h);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipMapLinearFilter;
  t.generateMipmaps = true;
  t.wrapS = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export function orrery(): Demo {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38,window.innerWidth/window.innerHeight,0.045,100);
  const hub = 2.28;
  const brass = metal(0xffbb61,0.18,0.81);
  const copper = metal(0xaa512e,0.22,0.65);
  const nickel = metal(0x98c2d3,0.13,0.94);
  const blue = metal(0x092838,0.21,0.54);
  const dark = metal(0x0e1322,0.24,0.38);
  const ice = lit(0x43dcff,3.8);
  const dim = lit(0x147cbe,1.4);
  const ember = lit(0xff7a39,4.4);
  const pearl = lit(0xffda95,2.4);
  const crystal = new THREE.MeshPhysicalMaterial({ transmission: 1, color: 0xbbfdff, ior: 1.52,
    roughness: 0.035, thickness: 0.64, attenuationColor: 0x4ad4fd, attenuationDistance: 0.72 });
  const unit = new THREE.SphereGeometry(1,48,28);
  const rivet = new THREE.SphereGeometry(1,10,6);

  const background = lit(0xffffff,0.57);
  background.map = surface(true);
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(96,48), background);
  sky.position.set(0,7,-34);
  scene.add(sky);
  scene.background = new THREE.Color(0x030814);

  const top = new THREE.Group();
  scene.add(top);
  top.position.y = hub;
  const plasma = lit(0xffffff,3.25);
  plasma.map = surface(false);
  const star = new THREE.Mesh(unit,plasma);
  star.scale.setScalar(0.81);
  top.add(star);

  const brassRing = (b: Batch, material: THREE.Material, radius: number, tube: number,
      z = 0, rotation: Vec = [0,0,0]) => {
    b.add(new THREE.TorusGeometry(radius,tube,8,168),material,[0,0,z],[1,1,1],rotation);
  };
  function gimbal(radius: number, hue: THREE.Material, ticks: number) {
    const b = new Batch();
    brassRing(b,brass,radius,0.043);
    brassRing(b,copper,radius-0.055,0.019);
    brassRing(b,hue,radius+0.011,0.012,0.042);
    brassRing(b,brass,radius+0.069,0.009);
    brassRing(b,hue,radius-0.055,0.007,-0.021);
    for (let k=0;k<ticks;k++) {
      const a = k*tau/ticks;
      const major = k % 6 === 0;
      const r = radius + (major ? 0.071 : 0.053);
      b.box(major ? hue : brass,[r*cos(a), r*sin(a), 0.02],[major?0.105:0.047,major?0.025:0.014,0.019],[0,0,a]);
    }
    for (let k=0;k<4;k++) {
      const a = k*tau/4;
      b.add(rivet,nickel,[radius*cos(a),radius*sin(a),0],[0.09,0.09,0.082]);
    }
    return b.build(top,true);
  }
  const outer = gimbal(1.94,ice,144);
  const middle = gimbal(1.57,pearl,96);
  const inner = gimbal(1.18,dim,72);

  const planets = new Batch();
  brassRing(planets,brass,2.56,0.017);
  brassRing(planets,dim,2.59,0.008);
  for (let j=0;j<10;j++) {
    const a = j*tau/10+0.08;
    const r = [0.25,0.083,0.14,0.18,0.074][j%5];
    const m = [crystal,brass,nickel,crystal,ember][j%5];
    planets.add(unit,m,[2.56*cos(a),2.56*sin(a),0],[r,r,r]);
    if (j % 5 === 0) {
      planets.add(new THREE.TorusGeometry(0.37,0.012,8,64),brass,[2.56*cos(a),2.56*sin(a),0],[1,1,1],[1,0.6,0]);
    }
  }
  const carousel = planets.build(top);

  const stage = new Batch();
  stage.box(metal(0x324660,0.055,0.72),[0,-0.08,0],[39,0.16,38]);
  function disc(m: THREE.Material, r: number, y: number, h: number) {
    stage.add(cylinder,m,[0,y,0],[r,h,r]);
  }
  disc(dark,1.21,0.048,0.096);
  disc(brass,1.16,0.104,0.026);
  disc(blue,1.14,0.124,0.037);
  disc(ice,1.06,0.154,0.024);
  disc(nickel,1.1,0.183,0.042);
  disc(dark,1.06,0.208,0.017);
  for (const r of [1.38,1.46,2.87,2.9,3.13,4.52,4.55,5.9]) {
    brassRing(stage, r===2.87 || r===4.55 ? dim : brass, r,0.009,0,[Math.PI/2,0,0]);
  }
  // Radial inlay in the obsidian floor.
  for(let j=0;j<192;j++) {
    const a = j*tau/192, major = j%8===0;
    stage.box(major ? ice : brass,[3*cos(a),0.003,3*sin(a)],[major?0.158:0.062,0.009,major?0.024:0.009],[0,-a,0]);
  }
  // Two brass bearings, crystal lenses and the receding observatory walls.
  for (const s of [-1,1]) {
    for (const j of [0,1]) {
      const x = s * (3.35+0.34*j);
      stage.box(blue,[x,1.14,-0.91],[0.24,2.28,0.44]);
      stage.box(brass,[x,1.14,-0.677],[0.14,2.2,0.028]);
      stage.box(ice,[x,1.17,-0.65],[0.022,1.94,0.018]);
      stage.box(nickel,[x,0.1,-0.91],[0.32,0.2,0.58]);
    }
    stage.add(unit,crystal,[3.51*s,hub+0.14,-0.9],[0.46,0.46,0.46]);
    for (const k of [-1,1]) {
      stage.add(new THREE.TorusGeometry(0.49,0.04,8,96),brass,[3.51*s,hub+0.14,-0.9],[1,1,1],[0,0.55*k,0]);
    }
    stage.add(cylinder,brass,[3.51*s,0.15,-0.91],[0.63,0.3,0.63]);
    for (let k=0;k<9;k++) {
      const x = s*(5.85+0.32*k), z = 3.2-2.21*k;
      stage.box(dark,[x,4.4,z],[0.59,8.8,0.58]);
      stage.box(copper,[x-s*0.27,4.4,z+0.26],[0.14,8.8,0.14]);
      stage.box(k%3===1 ? ember : dim,[x-s*0.33,4.4,z+0.3],[0.031,8.65,0.06]);
      for (let j=0;j<4;j++) {
        stage.box(brass,[x,0.18+j*0.095,z],[0.72,0.04,0.72]);
      }
    }
  }
  for (let i=0;i<72;i++) {
    const a = (i+0.5)*Math.PI/72;
    const r=14.6, x=cos(a)*r, z=-sin(a)*r;
    const h=0.84+cos(a*10)*0.22+(i%6===0?1:0);
    stage.box(blue,[x,h*0.5,z],[0.56,h,0.4],[0,Math.PI/2-a,0]);
    stage.box(i%6===0 ? pearl : dim,[x,h,z],[0.52,0.024,0.4],[0,Math.PI/2-a,0]);
  }
  stage.build(scene);
  const key = new THREE.PointLight(0xff883a,21,15,2);
  key.position.y = hub;
  key.castShadow = true;
  key.shadow.mapSize.set(512,512);
  key.shadow.normalBias = 0.004;
  scene.add(key);
  sun(scene,0xffdda0,2.8,[-6,12,8]);
  sun(scene,0x46caff,4.2,[10,8,-6]);
  scene.add(new THREE.HemisphereLight(0x93cdff,0x46608f,0.32));
  const zAxis = new THREE.Vector3(0,0,1);
  let orbit = 0, zoom = 0;
  return {
    scene,camera,reflectionBounces:2,exposure:0.94,bloom:0.34,aoRadius:1.3,lightRadius:0.032,duration:16,still:0,
    update(t,dt,keys) {
      orbit += (Number(!!(keys&2))-Number(!!(keys&1))) * dt;
      zoom += ((keys&4?1.7:0)-zoom)*Math.min(1,dt*4);
      const p = t*tau/16;
      outer.rotation.set(0.16+0.32*sin(p),0.33*cos(p),0.21+p);
      middle.rotation.set(0.6+0.42*sin(p*2),p+0.95,-0.37);
      inner.rotation.set(0.68+2*p,-0.48+0.4*sin(p),0.44);
      carousel.rotation.set(1.22,0.38*sin(p*2),p*2-0.12,"YXZ");
      carousel.rotateOnWorldAxis(zAxis,0.32);
      star.rotation.set(0.13*sin(p*2),p,-0.27);
      top.position.y = key.position.y = hub+0.055*sin(2*p);
      const a = 0.4*sin(p)+orbit, r = 10.45-1.75*sin(p)**2-zoom;
      camera.position.set(r*sin(a),1.69 + 1.82*(1-cos(p)),r*cos(a));
      camera.lookAt(0,1.45+0.68*sin(p)**2,0);
    },
  };
}
