// One indexed, vertex-coloured mesh per manta. Each has its own seven-bone
// skeleton and morph weight. The rest streams and material variants are shared.
import * as T from "three/webgpu";

const {sin,cos,abs,exp,pow,PI}=Math;
const tau=PI*2;
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const light=(hex:number,gain=1)=>new T.Color(hex).multiplyScalar(gain);
const glow=(hex:number,gain=1)=>new T.MeshBasicMaterial({color:light(hex,gain),side:T.DoubleSide});

function manta() {
  const p:number[]=[], c:number[]=[], bones:number[]=[], weights:number[]=[], morph:number[]=[], indices:number[]=[];
  function vertex(x:number,y:number,z:number, rgb:T.Color, a:number,b:number,w:number,dy:number) {
    p.push(x,y,z);
    c.push(rgb.r,rgb.g,rgb.b);
    bones.push(a,b,0,0);
    weights.push(1-w,w,0,0);
    morph.push(0,dy,0);
  }
  function patch(nx:number,ny:number,add:(u:number,v:number)=>void) {
    const base=p.length/3;
    for(let j=0;j<=ny;j++) for(let i=0;i<=nx;i++) {
      add(i/nx,j/ny);
      if(!i || !j) continue;
      const k=base+j*(nx+1)+i;
      indices.push(k-nx-2,k-1,k,k-nx-2,k,k-nx-1);
    }
  }
  const cyan=light(0x4dfaff,3), jade=light(0x15b9bb,.85), navy=light(0x041632), amber=light(0xff951a,4);
  // Swept fins, raised central keel and a pair of feeding lobes.
  patch(112,56,(u,v)=>{
    const s=u*2-1, a=abs(s), x=s*2.65;
    const lobe=exp(-((a-.125)**2)*870);
    const chord=1-pow(a,1.05);
    const nose=1.12-1.78*pow(a,1.18)+.78*lobe+.11*sin(9*a);
    const z=nose-(1-v)*(.018+2.42*chord+.78*lobe-.3*sin(a*PI));
    const rib=sin(PI*v);
    const y=exp(-a*a*25)*(.43*rib+.06)+.08*sin(8*a+2*v)*chord+.08*a+
      .076*lobe*pow(v,5)+.105*sin(PI*v)*chord;
    const band=sin(tau*(6*a+v*.55-.22*sin(4*v)));
    const spots=sin(58*s+5*v)*cos(35*v+a*17);
    const rgb=navy.clone().lerp(jade,.16+.57*a+.13*band+.1*sin(PI*v*2));
    if (v>.982 || v<.015 || a>.975) rgb.copy(cyan);
    else if (v>.948 || v<.049 || a>.94) rgb.copy(navy);
    else if (a>.16 && (spots>.91 || (band>.982 && v>.44))) rgb.copy(cyan).multiplyScalar(.87);
    else if (a<.014 || abs(v-.88+a*.22)<.009 && a>.13) rgb.copy(amber);
    else if (a<.20 && abs(sin((v+a*.6)*PI*9))<.25) rgb.lerp(cyan,.29);
    if ((a-.16)**2+((v-.845)*.83)**2<.00065) rgb.copy(amber).multiplyScalar(2);
    const wing=s<0 ? 1 : 3;
    const tip=a>.57;
    vertex(x,y,z,rgb,tip?wing:0,tip?wing+1:wing,clamp(tip?(a-.57)*2.7:(a-.10)*2.18),
      .19*chord*sin(v*tau+a*3)+.26*lobe*pow(v,5));
  });
  // The tail is connected to the same bone palette and BLAS.
  patch(8,40,(u,v)=>{
    const r=.075-.063*v, second=v>.52;
    vertex(cos(u*tau)*r,.19+sin(u*tau)*r+.16*v,-.69-v*3.5,
      v>.9 ? amber : u<.16 ? cyan : jade, second?5:0,second?6:5,
      clamp(second?(v-.52)*2.4:v*2), v*v*.27);
  });
  const g=new T.BufferGeometry();
  g.setIndex(indices);
  g.setAttribute("position",new T.Float32BufferAttribute(p,3));
  g.setAttribute("color",new T.Float32BufferAttribute(c,3));
  g.setAttribute("skinIndex",new T.Uint16BufferAttribute(bones,4));
  g.setAttribute("skinWeight",new T.Float32BufferAttribute(weights,4));
  g.computeVertexNormals();
  g.morphAttributes.position=[new T.Float32BufferAttribute(morph,3)];
  g.morphTargetsRelative=true;
  return g;
}

function rig(geometry:T.BufferGeometry,material:T.Material) {
  const mesh=new T.SkinnedMesh(geometry,material);
  const bones=Array.from({length:7},()=>new T.Bone());
  mesh.add(bones[0]);
  for (const start of [1,3,5]) {
    const sign=start===1 ? -1 : 1;
    bones[0].add(bones[start]);
    bones[start].add(bones[start+1]);
    if(start===5) {
      bones[start].position.z=-.71;
      bones[start+1].position.z=-1.72;
    } else {
      bones[start].position.x=.32*sign;
      bones[start+1].position.x=1.12*sign;
    }
  }
  mesh.bind(new T.Skeleton(bones));
  // The choreography deliberately includes off-camera reflection casters.
  mesh.frustumCulled=false;
  mesh.castShadow=true;
  return mesh;
}

function sanctuary(scene:T.Scene) {
  let seed=431;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  scene.background=light(0x041632);
  scene.add(new T.HemisphereLight(0xacdfff,0x2655ac,1.55));
  const sun=new T.DirectionalLight(0xffe2b8,2.5);
  sun.position.set(-3,8,4);
  sun.castShadow=true;
  scene.add(sun);
  const floor=new T.Mesh(new T.PlaneGeometry(114,108),new T.MeshStandardMaterial({
    color:0xb4d5ee,metalness:1,roughness:0,
  }));
  floor.rotation.x=-PI/2;
  floor.receiveShadow=true;
  scene.add(floor);
  const warm=glow(0xff7819,4), ice=glow(0x48eeff,2.5);
  // A backlit circular gate on the far side of a black mirror.
  for(const [radius,tube,material] of [
    [6.3,.09,warm],[6.57,.016,warm],[7.5,.026,ice],[7.77,.013,ice],
  ] as const) {
    const rim=new T.Mesh(new T.TorusGeometry(radius,tube,6,144),material);
    rim.position.set(0,3,-25);
    scene.add(rim);
  }
  const disk=new T.Mesh(new T.CircleGeometry(6.24,144),glow(0x351536));
  disk.position.set(0,3,-25.2);
  scene.add(disk);
  const matrix=new T.Matrix4();
  function scatter(geometry:T.BufferGeometry,material:T.Material,count:number,place:(i:number)=>T.Matrix4) {
    const o=new T.InstancedMesh(geometry,material,count);
    for(let i=0;i<count;i++) o.setMatrixAt(i,place(i));
    scene.add(o);
    return o;
  }
  scatter(new T.BoxGeometry(),warm,96,i=>{
    const a=tau*i/96;
    return matrix.makeRotationZ(a).scale(new T.Vector3(.05,i%4?.21:.54,.06)).setPosition(-6.94*sin(a),3+6.94*cos(a),-25);
  });
  const stone=glow(0x061228);
  scatter(new T.BoxGeometry(),stone,78,i=>{
    const x=(i%2?1:-1)*(6+20*random()), z=-34+28*random();
    const h=.7+random()**2*(abs(x)-2);
    return matrix.makeScale(.46+1.33*random(),h,1.5).setPosition(x,h/2,z);
  });
  scatter(new T.BoxGeometry(),ice,62,i=>{
    const z=-26+26*random(),x=(i%2?1:-1)*(5.6+7*random());
    const h=.34+random()**3*8;
    return matrix.makeScale(.025,h,.025).setPosition(x,h/2,z);
  });
  scatter(new T.BoxGeometry(),warm,34,i=>{
    const z=-24+i%17*1.9;
    return matrix.makeScale(.036,.02,.85).setPosition((i%2?1:-1)*4.6,.011,z);
  });
  scatter(new T.OctahedronGeometry(),glow(0x91ebff,3),320,()=>{
    const r=.006+.032*random()**3;
    return matrix.makeScale(r,r,r).setPosition(45*random()-22.5,.25+16*random(),-32+32*random());
  });
}

export function tidalSchool(count:number) {
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(43,1,.08,140);
  sanctuary(scene);
  const geometry=manta();
  const materials=[0xffffff,0x68e2ff,0xd2a2ff].map(color=>new T.MeshStandardMaterial({
    color,vertexColors:true,emissive:0x022335,roughness:.5,metalness:.08,side:T.DoubleSide
  }));
  const school:ReturnType<typeof rig>[]=[], pool:typeof school=[];
  function setCount(n:number) {
    while(school.length>n) scene.remove(school.pop()!);
    while(school.length<n) {
      const i=school.length;
      const actor=pool[i]??=rig(geometry,materials[i%materials.length]);
      school.push(actor);
      scene.add(actor);
    }
  }
  setCount(count);
  function resize(aspect:number) {
    camera.aspect=aspect;
    camera.fov=2*Math.atan(Math.tan(21.5*PI/180)*Math.max(1,1.66/aspect))*180/PI;
    camera.updateProjectionMatrix();
  }
  function animate(t:number, strength=1, orbit=0) {
    for(let i=0;i<school.length;i++) {
      const o=school[i], b=o.skeleton.bones;
      const phase=i*2.39996323;
      const cycle=t*(2.7+.17*(i%5))+phase;
      const row=Math.floor((i-1)/2);
      const z=i ? -2.8-(row*3.1)%20+.8*sin(t*.48+phase) : 2.1+.38*sin(t*.7);
      const x=i ? (i%2?1:-1)*(3.7+(i>9 ? 5.4 : 1.65)*cos(phase*.7)+1.21*sin(phase+t*.42)) : .86*sin(.74*t);
      const y=i ? 1.75+((row*2.11)%5.2)+.5*sin(.56*t+phase) : 1.98+.20*sin(cycle-.7);
      o.position.set(x,y,z);
      o.scale.setScalar(i===0 ? 1.16 : i<10 ? .6+.16*sin(phase) : .26+.11*sin(phase));
      o.rotation.set(.11+.072*sin(cycle-.35),.45*cos(t*.51+phase),.14*sin(.83*t+phase));
      for(const k of [1,3]) {
        const f=k===1?-1:1;
        b[k].rotation.z=f*strength*(.065+.43*sin(cycle));
        b[k+1].rotation.z=f*strength*.41*sin(cycle-.96);
      }
      b[5].rotation.y=.35*strength*cos(cycle*.57);
      b[6].rotation.y=.49*strength*cos(cycle*.57-1.8);
      o.morphTargetInfluences![0]=.5+.5*sin(cycle-.62);
    }
    camera.position.set(1.36*sin(.48*t)+orbit,4.58+.43*cos(.53*t),13.58+.48*cos(.4*t));
    camera.lookAt(0,1.23,0);
  }
  return {scene,camera,school,animate,resize,setCount};
}
