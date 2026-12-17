import test from 'node:test';
import assert from 'node:assert/strict';
import {planModule} from '../tools/plan.ts';
import {applyPlan} from '../runtime/modules.ts';
import {geometryKernels} from '../runtime/geometry.ts';

// Generate the vector formula independently of the guest compiler. Vary the
// field names, order and zero case to exercise dataflow, not text matching.
function loop(zero:boolean){
  const lanes=[0,1,2],k=lanes.map(i=>i?'row+'+i:'row');
  const statements=['let row=vertex*3, phi=radians[vertex]*fraction;'];
  if(zero)statements.push('if(phi===0){'+k.map(j=>'outP['+j+']=P['+j+'];outV['+j+']=V['+j+'];').join('')+'continue;}');
  statements.push('const sn=Math.sin(phi), cs=Math.cos(phi);');
  for(const i of lanes)statements.push('const a'+i+'=axis['+k[i]+'];');
  for(const v of ['V','P']){
    for(const i of lanes)statements.push('let '+v+i+'='+v+'['+k[i]+']'+(v==='P'?'-pivot['+k[i]+']':'')+';');
    statements.push('const projection'+v+'='+lanes.map(i=>v+i+'*a'+i).join('+')+';');
    for(const i of lanes){
      const j=(i+1)%3,l=(i+2)%3;
      statements.push('out'+v+'['+k[i]+']='+(v==='P'?'pivot['+k[i]+']+':'')+
        'cs*'+v+i+'+sn*(a'+j+'*'+v+l+'-a'+l+'*'+v+j+')+a'+i+'*projection'+v+'*(1-cs);');
    }
  }
  return 'for(let vertex=0;vertex<radians.length;vertex++){'+statements.join('\n')+'}';
}
const transform=(s:string)=>applyPlan(s,planModule(new TextEncoder().encode(s),'auto').plan);
test('the paired position/direction kernel preserves both zero conventions and ordinary JS fallthrough',()=>{
  for(const zero of [true,false]){
    const js=loop(zero);
    const prepared=transform(js);
    assert.match(prepared,/\.rotate\?\./);
    const invoke=new Function('globalThis','outP','outV','P','V','pivot','axis','radians','fraction',prepared);
    let count=0;
    const host={__threeRTGeometry:{rotate(...args:any[]){
      count++;
      assert.deepEqual(args.slice(2,8),[points,directions,origin,axes,weights,2]);
      assert.equal(args[8],zero);
      return false;
    }}};
    const points=new Float32Array([1,4,3,1,1,1]);
    const directions=new Float32Array([0,1,0,0,1,0]);
    const origin=new Float32Array([0,0,0,2**54,0,0]);
    const axes=new Float32Array([0,0,1,1,0,0]);
    const weights=new Float32Array([Math.PI/4,0]);
    const p=new Float32Array(6),v=new Float32Array(6);
    invoke(host,p,v,points,directions,origin,axes,weights,2);
    assert.equal(count,1);
    assert.ok(Math.abs(p[0]+4)<1e-6&&Math.abs(v[0]+1)<1e-6);
    assert.equal(p[3],zero?1:0);
    invoke(host,p,v,points,directions,origin,axes,[],2);
    assert.equal(count,1);
    invoke({},p,v,points,directions,origin,axes,weights,2);
    assert.equal(count,1);
  }
});

test('different math, arbitrary side effects and typed-array aliasing never use the kernel',()=>{
  const js=loop(true);
  for(const [from,to] of [
      ['1-cs','1+cs'], ['sn*','-sn*'], ['P0*a0','P0*a2'], ['row+1','row+2'],
      ['Math.sin','custom.sin'], ['Math.cos(phi)','Math.cos(phi+1)'],
      ['continue;','tick();continue;'], ['vertex++','vertex+=2'],
      ['outV[row]=','another[row]='], ['phi===0','phi<0']]){
    const other=js.replace(from,to);
    assert.notEqual(other,js,from);
    assert.equal(transform(other),other,from);
  }
  const native=geometryKernels({sphere(){},endpointFaces(){},rotateTriples(){assert.fail('unsafe input');}})!;
  const v=()=>new Float32Array([1,2,3]);
  const shared=v(),w=new Float32Array([.75]);
  assert.equal(native.rotate(shared,v(),shared,v(),v(),v(),w,1),null);
  assert.equal(native.rotate(v(),v(),v(),v(),v(),v(),w,1,true,{...Math}),null);
});
