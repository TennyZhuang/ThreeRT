// One instanced geometry, two rotating rings, and a controllable key light.
const g=globalThis as any, T=g.THREE, S=g.TSL;
const native=!!g.__native;
const render=async()=>{
  const canvas=native?g.__threertGpuCanvas:document.body.appendChild(document.createElement('canvas'));
  const settings={canvas,antialias:false};
  const renderer=native?await g.ThreeRT.createRenderer({prefer:['raster'],fallback:'throw'},settings):
    new T.WebGPURenderer(settings);
  renderer.setSize(innerWidth,innerHeight,!native);
  renderer.setPixelRatio(g.__boot.resolution/540);
  await renderer.init();
  g.__androidPost?.(JSON.stringify({type:'backing',width:canvas.width,height:canvas.height}));
  const scene=new T.Scene();
  scene.background=new T.Color(0x0d1220);
  const camera=new T.PerspectiveCamera(38,innerWidth/innerHeight,.1,100);
  const sun=new T.DirectionalLight(0xffd8a0,3.2);
  sun.position.set(4,5,3);
  scene.add(sun,new T.HemisphereLight(0xb0d6ff,0x321439,1.7));
  // Wind the bands around the local surface so turning the planet and
  // moving the lamp exercise different inputs of one TSL graph.
  const rock=new T.MeshStandardNodeMaterial({roughness:.55,metalness:.08,flatShading:true});
  const p=S.positionLocal;
  const eddy=S.sin(p.x.mul(3).add(p.y.mul(2))).mul(.92).add(S.sin(p.z.mul(4)).mul(.72));
  const field=p.y.mul(10).add(eddy);
  const tide=S.smoothstep(-.8,.8,S.sin(field));
  const seams=S.smoothstep(.88,.97,S.cos(field.mul(2.0)));
  const strata=S.mix(S.color(0xa83329),S.color(0xff793c),tide);
  rock.colorNode=S.mix(strata,S.color(0xffc675),seams);
  rock.emissiveNode=S.color(0xff5d29).mul(seams.mul(.22));
  const sphere=new T.Mesh(new T.IcosahedronGeometry(1.45,6),rock);
  sphere.rotation.z=.24;
  scene.add(sphere);
  const rings=[0,1].map(k=>{
    const count=360;
    const m=new T.InstancedMesh(new T.IcosahedronGeometry(.08,0),new T.MeshStandardMaterial({metalness:.18,roughness:.43}),count);
    const obj=new T.Object3D();
    for(let i=0;i<count;i++){
      const a=i*2.399963, r=2.18+k*.73+.33*Math.sin(a*.783);
      obj.position.set(Math.sin(a)*r,.14*Math.cos(i),Math.cos(a)*r);
      obj.rotation.set(a,.3*a,i);
      obj.scale.setScalar(.45+.5*(Math.sin(i*11)+1));
      obj.updateMatrix();m.setMatrixAt(i,obj.matrix);
      m.setColorAt(i,new T.Color(i%3===0?0xff9650:k===1?0x67bbc0:0xffe0aa));
    }
    const pivot=new T.Group();
    pivot.rotation.set(.24+k*.56,0,.3-k*.96);
    pivot.add(m);scene.add(pivot);
    return m;
  });
  let angle=0,stick=0,left=false,right=false,paused=false;
  let drag:{id:number,x:number}|undefined;
  const input=(e:any)=>{
    if(e.type==='suspend'){stick=0;left=right=false;drag=undefined;}
    if(e.type==='axis')stick=e.lx;
    if(e.type==='button'){
      if(e.code==='left')left=e.down;
      if(e.code==='right')right=e.down;
    }
    if(e.type==='touch'){
      if(e.phase==='down'&&!drag)drag={id:e.id,x:e.x};
      else if(drag&&drag.id===e.id){
        if(e.phase==='move'){
          angle-=(e.x-drag.x)*Math.PI*2/innerWidth;
          drag.x=e.x;
        }else drag=undefined;
      }
    }
  };
  // The dev reference and fixed benchmark both measure just the scene.
  const hud=g.ThreeRT?.extensions?.get('pocket')?.hooks;
  if(hud){
    hud.panel(26,26,5,47,0xff995c,2);
    hud.label(44,20,235,33,'Orbit Foundry',5);
    const key=hud.label(45,54,235,22,'Key light on the right',2,0xc3ccdf);
    hud.label(26,463,320,52,'Drag or use the left stick to orbit',2,0xc3ccdf);
    hud.button(634,463,154,'a','Flip light',()=>{
      sun.position.x*=-1;
      key.setText(sun.position.x>0?'Key light on the right':'Key light on the left');
    });
    const motion=hud.button(800,463,134,'x','Pause',()=>{
      paused=!paused;
      motion.setText(paused?'Resume':'Pause');
    },0x79dbcd);
    hud.onInput(input);
  }else{
    g.__inputEvent=(e:any)=>{
      input(e);
      if(e.type==='button'&&e.down&&e.code==='a')sun.position.x*=-1;
    };
  }
  g.__trial={phase:'active',startedAt:performance.now()};
  g.__androidPost?.(JSON.stringify({type:'trial',phase:'active',reason:'showcase'}));
  let last=0,elapsed=0;
  function frame(t:number){
    const dt=Math.max(0,Math.min(50,t-last));
    last=t;
    if(!paused)elapsed+=dt;
    angle+=(stick||Number(right)-Number(left))*.0024*dt;
    // Keep the outer ring inside the frame while orbiting on a 16:9 display.
    camera.position.set(Math.sin(angle)*10.6,3.2,Math.cos(angle)*10.6);
    camera.lookAt(0,0,0);
    sphere.rotation.y=elapsed*.00035;
    rings[0].rotation.y=elapsed*.00022;rings[1].rotation.y=-elapsed*.00017;
    renderer.render(scene,camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
};
render().catch(e=>{console.error(e.stack||String(e));g.__androidPost?.(JSON.stringify({type:'error',message:String(e)}));});
