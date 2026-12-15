import {selectedSpans,type InstanceSpans} from './spans.ts';

// Compact matrix-only draws into a private mesh. If IDs are observable,
// the optional span path leaves colors, data buffers and ordering intact.
type Counts={instances:number;culled:number;instanceWrites:number};
export function visibleInstances(renderer:any,stats:Counts,eligible:(o:any,g:any,m:any)=>boolean,spans?:InstanceSpans) {
  const cache=new WeakMap<object,any>();
  const live=new Set<any>();
  const dispose=renderer.dispose;
  renderer.dispose=function(...args:any[]){
    for (const record of live) record.release();
    return dispose?.apply(this,args);
  };
  let frustum:any,projection:any,sphereTmp:any;
  const planes=new Float64Array(24);
  function record(o:any,g:any,m:any,compact:boolean) {
    const count=o.count;
    const mesh=compact?new o.constructor(g,m,count):null;
    if(mesh){mesh.receiveShadow=o.receiveShadow;mesh.castShadow=o.castShadow;}
    const v:any={mesh,count,ranges:compact?null:new Uint32Array(16),bounds:new Float64Array(count*4),
      transformed:o.matrixWorld.clone(),local:g.boundingSphere.clone(),version:-1,
      source:o.instanceMatrix,selection:new Int32Array(count),length:-1,
      row:{object:mesh,material:m,geometry:g,group:null},release(){
        if (!live.delete(v)) return;
        cache.delete(o);
        o.removeEventListener("dispose",v.release);
        g.removeEventListener("dispose",v.release);
        mesh?.dispose();
      }};
    live.add(v);cache.set(o,v);
    o.addEventListener("dispose",v.release);
    g.addEventListener("dispose",v.release);
    return v;
  }
  return function visible(row:any,camera:any,first:boolean,minDiameter=0,padding=1) {
    const {object:o,geometry:g,material:m}=row;
    if (!o.isInstancedMesh || !camera || camera.isArrayCamera || !camera.projectionMatrix ||
        o.count<1 || o.count>8192 || o.morphTexture || row.group || o.occlusionTest ||
        !(o.instanceMatrix?.array instanceof Float32Array) ||
        !renderer.drawingPipeline?._frustum) return row;
    const compact=!o.instanceColor&&eligible(o,g,m);
    if(!compact&&!spans)return row;
    if (!g.boundingSphere) g.computeBoundingSphere();
    if (!g.boundingSphere) return row;
    const v=cache.get(o)??record(o,g,m,compact);
    if (v.count!==o.count || v.source!==o.instanceMatrix || v.row.geometry!==g ||
        v.row.material!==m || !!v.mesh!==compact) return row;
    if (first || !frustum) {
      frustum??=renderer.drawingPipeline._frustum.clone();
      projection??=camera.projectionMatrix.clone();
      projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projection,camera.coordinateSystem,camera.reversedDepth);
      const fp=frustum.planes;
      for (let i=0,k=0;i<6;i++,k+=4) {
        const p=fp[i],n=p.normal;
        planes[k]=n.x;planes[k+1]=n.y;planes[k+2]=n.z;planes[k+3]=p.constant;
      }
    }
    const transform=o.matrixWorld,buf=o.instanceMatrix.array;
    const b=v.bounds;
    let changed=false;
    if(v.version!==v.source.version || !v.transformed.equals(transform) || !v.local.equals(g.boundingSphere)) {
      v.version=v.source.version;
      v.transformed.copy(transform);
      v.local.copy(g.boundingSphere);
      sphereTmp??=g.boundingSphere.clone();
      // Pool allocators often rewrite hundreds of already world-space
      // matrices. Apply affine matrices directly to the local bound, with
      // the same maximum column length used by Sphere.applyMatrix4.
      const a=transform.elements,c=v.local.center,r=v.local.radius;
      const translationOnly=a[0]===1&&a[5]===1&&a[10]===1&&a[15]===1&&
        !a[1]&&!a[2]&&!a[3]&&!a[4]&&!a[6]&&!a[7]&&!a[8]&&!a[9]&&!a[11];
      for(let i=0,t=0;i<o.count;i++,t+=4){
        const k=i*16;
        if(translationOnly&&buf[k+3]===0&&buf[k+7]===0&&buf[k+11]===0&&buf[k+15]===1){
          const xx=buf[k],xy=buf[k+1],xz=buf[k+2],yx=buf[k+4],yy=buf[k+5],yz=buf[k+6];
          const zx=buf[k+8],zy=buf[k+9],zz=buf[k+10];
          b[t]=xx*c.x+yx*c.y+zx*c.z+buf[k+12]+a[12];
          b[t+1]=xy*c.x+yy*c.y+zy*c.z+buf[k+13]+a[13];
          b[t+2]=xz*c.x+yz*c.y+zz*c.z+buf[k+14]+a[14];
          b[t+3]=-r*Math.sqrt(Math.max(xx*xx+xy*xy+xz*xz,yx*yx+yy*yy+yz*yz,zx*zx+zy*zy+zz*zz));
          continue;
        }
        projection.fromArray(buf,k).premultiply(transform);
        sphereTmp.copy(v.local).applyMatrix4(projection);
        b[t]=sphereTmp.center.x;
        b[t+1]=sphereTmp.center.y;
        b[t+2]=sphereTmp.center.z;
        b[t+3]=-sphereTmp.radius;
      }
      changed=true;
    }
    let count=0;
    const view=camera.matrixWorldInverse.elements;
    const cutoff=minDiameter>0?minDiameter/(renderer.domElement.height*camera.projectionMatrix.elements[5]):0;
    const p0=planes[0],p1=planes[1],p2=planes[2],p3=planes[3];
    const p4=planes[4],p5=planes[5],p6=planes[6],p7=planes[7];
    const p8=planes[8],p9=planes[9],p10=planes[10],p11=planes[11];
    const p12=planes[12],p13=planes[13],p14=planes[14],p15=planes[15];
    const p16=planes[16],p17=planes[17],p18=planes[18],p19=planes[19];
    const p20=planes[20],p21=planes[21],p22=planes[22],p23=planes[23];
    for (let i=0,t=0;i<o.count;i++,t+=4) {
      const x=b[t],y=b[t+1],z=b[t+2],negR=b[t+3]*padding;
      if (negR===0 || p0*x+p1*y+p2*z+p3<negR ||
          p4*x+p5*y+p6*z+p7<negR ||
          p8*x+p9*y+p10*z+p11<negR ||
          p12*x+p13*y+p14*z+p15<negR ||
          p16*x+p17*y+p18*z+p19<negR ||
          p20*x+p21*y+p22*z+p23<negR) continue;
      if(cutoff>0 && (view[2]*x+view[6]*y+view[10]*z+view[14])*cutoff<negR)continue;
      if(v.selection[count]!==i) {v.selection[count]=i;changed=true;}
      count++;
    }
    stats.instances+=o.count;
    stats.culled+=o.count-count;
    if(!count || count===o.count) {
      v.length=-1;
      return count?row:null;
    }
    const mesh=v.mesh;
    if(!mesh){
      spans!.set(o,m,camera,selectedSpans(v.selection,count,v.ranges));
      return row;
    }
    if(changed || count!==v.length){
      v.length=mesh.count=count;
      const out=mesh.instanceMatrix.array;
      for(let i=0;i<count;i++) {
        const k=v.selection[i]*16;
        out.set(buf.subarray(k,k+16),i*16);
      }
      mesh.instanceMatrix.needsUpdate=true;
      stats.instanceWrites++;
    }
    mesh.matrixWorld.copy(transform);
    mesh.layers.mask=o.layers.mask;
    mesh.renderOrder=o.renderOrder;
    v.row.clippingContext=row.clippingContext;
    return v.row;
  };
}
