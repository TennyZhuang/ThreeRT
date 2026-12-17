import {unpackTriples} from './geometry.ts';

// BufferAttribute.array exposes storage, not normalized, de-interleaved
// values. A producer that needs contiguous CPU data declares a complete
// attribute set once, independent of rendering quality and device.
export function packCpuAttributes(geometry:any,names:readonly string[]|undefined) {
  const attrs=geometry?.attributes,position=attrs?.position;
  if(!names?.length||!geometry?.isBufferGeometry||!position?.isBufferAttribute||
      position.isInterleavedBufferAttribute||!(position.array instanceof Float32Array))return;
  const pending:[string,any][]=[];
  for(const name of names){
    const a=attrs[name];
    if(!a||!(a.isBufferAttribute||a.isInterleavedBufferAttribute)||a.count!==position.count||
        a.isInstancedBufferAttribute||a.data?.isInstancedInterleavedBuffer||
        !Number.isInteger(a.itemSize)||a.itemSize<1||a.itemSize>4||typeof a.getComponent!=='function')return;
    if(!a.isInterleavedBufferAttribute&&a.array instanceof Float32Array&&!a.normalized)continue;
    const triple=unpackTriples(a);
    const values=triple??new Float32Array(a.count*a.itemSize);
    if(!triple)for(let i=0,k=0;i<a.count;i++)for(let j=0;j<a.itemSize;j++)values[k++]=a.getComponent(i,j);
    // Use a constructor in the publisher's Three.js realm.
    const packed=new position.constructor(values,a.itemSize,false);
    packed.name=a.name;
    const usage=a.isInterleavedBufferAttribute?a.data.usage:a.usage;
    if(usage!==undefined)packed.setUsage(usage);
    pending.push([name,packed]);
  }
  for(const [name,a] of pending)geometry.setAttribute(name,a);
}
