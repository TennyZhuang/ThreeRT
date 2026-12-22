import assert from "node:assert/strict";
import test from "node:test";
import { planRayGrid } from "../src/hybrid-options.ts";
import * as T from "three/webgpu";
import { NormalMaterials } from "../src/hybrid-prepass.ts";
import { visibilityWGSL } from "../src/hybrid-visibility.ts";

test("only the indirect dispatch traces panes and shares one material program with opaque receivers",()=>{
  const base={bounce:"// test",temporal:true,grid:planRayGrid({rayScale:0.5}),guide:true};
  const plain=visibilityWGSL("",base);
  assert.ok(!plain.includes("thinGuide"));
  for(const split of [true,false]){
    const code=visibilityWGSL("",{...base,split,thinReflections:true});
    const main=code.slice(code.indexOf("fn main("),code.indexOf("fn resolve("));
    assert.equal(main.split("indirect(").length-1,1);
    assert.equal(main.split("textureStore(thinOutput").length-1,1);
    assert.ok(main.indexOf("paneZ>=z")>main.indexOf("fn indirectLight("));
    assert.ok(main.includes("query = EyeRay("));
    assert.ok(main.includes("query.specular,layer==0u)"));
    const repair=visibilityWGSL("",{...base,split,thinReflections:true,coverageRepair:true});
    assert.ok(repair.includes("query.specular,layer==0u && !repair)"));
    const bindings=Array.from(code.matchAll(/@binding\((\d+)\)/g),m=>Number(m[1]));
    assert.equal(new Set(bindings).size,bindings.length);
  }
});

test("a thin guide writes independent depth and preserves the source alpha blend",()=>{
  const pane=new T.MeshStandardMaterial({transparent:true,depthWrite:false,opacity:0.43,side:T.DoubleSide});
  const geometry=new T.PlaneGeometry();
  const materials=new NormalMaterials(true);
  materials.begin();
  const guide=materials.get(pane,geometry,false);
  assert.ok(guide.depthWrite && guide.depthTest && !guide.transparent);
  assert.ok(pane.transparent && !pane.depthWrite);
  assert.equal(pane.opacity,0.43);
  assert.equal(guide.side,T.DoubleSide);
  materials.end();
  materials.dispose();
  pane.dispose();
  geometry.dispose();
});
