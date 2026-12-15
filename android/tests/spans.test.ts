import assert from 'node:assert/strict';
import {test} from 'node:test';
import {InstancedBufferAttribute} from 'three/src/core/InstancedBufferAttribute.js';
import {Matrix4} from 'three/src/math/Matrix4.js';
import {PerspectiveCamera} from 'three/src/cameras/PerspectiveCamera.js';
import {instanceRanges} from '../../raster/js/programs.ts';
import {instanceSpans,selectedSpans,spriteSpans} from '../../raster/js/spans.ts';
import {attributeColor} from '../../raster/js/forward.ts';

test('bounded instance spans stay ordered, cover every selected ID, and never change the source',()=>{
  const ids=Int32Array.of(0,1,3,9,10,27,49,75,86,90,112);
  const source=ids.slice();
  const ranges=selectedSpans(ids,ids.length,new Uint32Array(6));
  assert.deepEqual([...ranges],[0,4,9,2,27,86]);
  assert.deepEqual(ids,source);
  for(const id of ids)assert.ok([0,2,4].some(i=>id>=ranges[i]&&id<ranges[i]+ranges[i+1]));
});

test('inactive sprites disappear and active windows keep source indices and view scope',()=>{
  const backend:any={};
  const spans=instanceSpans({backend})!;
  const visible=spriteSpans(spans);
  const object={isSprite:true,count:512};
  const scale=new InstancedBufferAttribute(new Float32Array(512),1);
  const axis={type:'BufferAttributeNode',instanced:true,value:scale};
  const material:any={isSpriteNodeMaterial:true,scaleNode:axis};
  const camera={};
  const ro={object,material,camera};
  const draw={instanceCount:512};
  const read=backend[instanceRanges];
  assert.equal(visible(object,material,camera),false);
  scale.setX(57,2);scale.setX(61,1);scale.needsUpdate=true;
  assert.equal(visible(object,material,camera),true);
  assert.deepEqual([...read(ro,draw)],[57,5]);
  assert.equal(read({...ro,camera:{}},draw),undefined);
  assert.equal(read({...ro,material:{}},draw),undefined);
  assert.equal(read(ro,{instanceCount:1}),undefined);
  spans.clear();
  assert.equal(read(ro,draw),undefined);
  material.scaleNode={type:'JoinNode',nodes:[{},axis],nodeType:'vec2'};
  scale.setX(57,0);scale.setX(61,0);scale.needsUpdate=true;
  assert.equal(visible(object,material,camera),false);
  assert.equal(visible(object,{...material,vertexNode:{}},camera),true);
  assert.equal(visible(object,{...material,onBeforeRender(){}},camera),true);
  scale.meshPerAttribute=2;
  assert.equal(visible(object,material,camera),true);
  assert.equal(instanceSpans({backend}),undefined);
});

test('fast vertex colors are literal attributes only, never material expressions or deformation',()=>{
  const geometry={attributes:{position:{count:20},color:{itemSize:3,array:new Float32Array(60),usage:35044}}};
  const m={isMeshStandardNodeMaterial:true,colorNode:{type:'AttributeNode',getAttributeName:()=>'color'}};
  assert.equal(attributeColor(m,geometry),true);
  assert.equal(attributeColor({...m,envMap:{isCubeTexture:true,isRenderTargetTexture:true}},geometry),true);
  assert.equal(attributeColor({...m,envMap:{isCubeTexture:true}},geometry),false);
  for(const extra of [{positionNode:{}},{colorNode:{type:'OperatorNode'}},{fragmentNode:{}},
    {normalNode:{}},{emissiveNode:{}},{isMeshPhysicalNodeMaterial:true},{envMap:{}}]){
    assert.equal(attributeColor({...m,...extra},geometry),false);
  }
});

test('dense camera-facing sprite pools respect coverage and preserve source order',()=>{
  const backend:any={};
  const spans=instanceSpans({backend})!;
  const visible=spriteSpans(spans);
  const count=256;
  const object={isSprite:true,count,center:{x:.5,y:.5},matrixWorld:new Matrix4()};
  const scale=new InstancedBufferAttribute(new Float32Array(count).fill(1),1);
  const pos=new InstancedBufferAttribute(new Float32Array(count*3),3);
  for(let i=0;i<count;i++)pos.setZ(i,-1);
  const node=(a:any)=>({type:'BufferAttributeNode',instanced:true,updateType:'none',value:a});
  const material={isSpriteNodeMaterial:true,transparent:true,depthWrite:false,sizeAttenuation:true,
    scaleNode:node(scale),positionNode:node(pos)};
  const camera=new PerspectiveCamera(90,1,.1,100);
  const ro={object,material,camera};
  const read=()=>backend[instanceRanges](ro,{instanceCount:count});
  assert.equal(visible(object,material,camera,1),true);
  const ids=[...read()];
  assert.ok(ids.length>=2&&ids.length<=8);
  assert.ok(ids.every((v,i)=>i%2?v===1:v>=0&&v<count&&(!i||v>ids[i-2])));
  spans.clear();
  visible(object,material,camera,1);
  assert.deepEqual([...read()],ids);
  assert.equal(scale.version,0);
  assert.equal(pos.version,0);
  spans.clear();
  camera.position.z=40;
  camera.updateMatrixWorld();
  visible(object,material,camera,1);
  assert.equal(read(),undefined);
});
