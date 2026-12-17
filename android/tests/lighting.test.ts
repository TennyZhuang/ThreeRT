import test from 'node:test';
import assert from 'node:assert/strict';
import {installLighting} from '../runtime/lighting.ts';

function materials(boot:any) {
  const add=installLighting(boot);
  class Lambert {
    setupLightingModel(){return {indirect(){return 'diffuse';}};}
  }
  class Standard {
    setupLightingModel(_builder:any){return {indirect(_b:any){return 'original';}};}
    setupVariants(_builder:any){return 'variants';}
  }
  class Physical extends Standard {}
  add('isMeshStandardNodeMaterial',Standard);
  add('isMeshPhysicalNodeMaterial',Physical);
  const builder={renderer:{},scene:{}};
  assert.equal(new Standard().setupVariants(builder),'variants');
  add('isMeshLambertNodeMaterial',Lambert);
  return {Standard,Physical,builder};
}

test('only explicit fast lighting trades specular for diffuse and keeps indirect irradiance',()=>{
  const step={shaderFastMath:false};
  const {builder,Standard,Physical}=materials({preset:'rapid',renderPolicy:{current:step}});
  for(const Material of [Standard,Physical]){
    const mat=new Material();
    assert.equal(mat.setupVariants(builder),'variants');
    step.shaderFastMath=true;
    assert.equal(mat.setupVariants(builder),undefined);
    const light=mat.setupLightingModel(builder);
    const observed:unknown[]=[];
    const iblIrradiance={};
    assert.equal(light.indirect({context:{iblIrradiance,irradiance:{addAssign:(v:unknown)=>observed.push(v)}}}),'diffuse');
    assert.deepEqual(observed,[iblIrradiance]);
    step.shaderFastMath=false;
    assert.equal(mat.setupVariants(builder),'variants');
    assert.equal(mat.setupLightingModel(builder).indirect({}),'original');
  }
});

test('per-material probes and transmission retain all physical variants',()=>{
  for(const tileBandwidthConstrained of [true,false]){
    const {builder,Physical}=materials({preset:'rapid',deviceProfile:{tileBandwidthConstrained}});
    for(const props of [{transmission:0.1},{transmissionNode:{}},{envMap:{}}]){
      const mat=Object.assign(new Physical(),props);
      assert.equal(mat.setupVariants(builder),'variants');
      assert.equal(mat.setupLightingModel(builder).indirect({}),'original');
    }
    const environment={...builder,scene:{environment:{}}};
    assert.equal(new Physical().setupVariants(environment),tileBandwidthConstrained?undefined:'variants');
  }
});

test('the mobile adaptive path leaves non-budgeted renders intact',()=>{
  const {builder,Standard}=materials({preset:'mobile',adaptive:true});
  assert.equal(new Standard().setupVariants(builder),'variants');
  assert.equal(new Standard().setupLightingModel(builder).indirect({}),'original');
});
