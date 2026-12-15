import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {geometryRevision} from '../runtime/geometry.ts';
import {installVisualLod,visualPose} from '../runtime/pose.ts';
import {planPose} from '../tools/pose-plan.ts';
import type {Edit,Modules} from '../runtime/modules.ts';

test('a bake is restricted to its reviewed visual revision and performance quality',()=>{
  const game={trial:'anatomy',entry:'file',revision:{modules:{file:{sha256:geometryRevision}}}};
  const g=globalThis as any;
  for (const tune of ['bridge','handheld']) {
    installVisualLod({game,tune,preset:'rapid'});
    assert.equal(g.__threeRTVisualPose,visualPose);
    installVisualLod({game,tune,preset:'original'});
    assert.equal(g.__threeRTVisualPose,undefined);
  }
  installVisualLod({game,tune:'stock',preset:'rapid'});
  assert.equal(g.__threeRTVisualPose,undefined);
  installVisualLod({game:{...game,entry:'unknown'},tune:'handheld',preset:'rapid'});
  assert.equal(g.__threeRTVisualPose,undefined);
  const unrelated:Edit[]=[];
  planPose(null,'unknown',unrelated);
  assert.deepEqual(unrelated,[]);
  const table:Record<string,{modules:Modules}>=JSON.parse(
    readFileSync(new URL('../catalog/modules.json',import.meta.url),'utf8'));
  const planned=Object.values(table).flatMap(r=>Object.values(r.modules)).filter(
    p=>p.edits.some(([,,s])=>s.includes('__threeRTVisualPose')));
  assert.deepEqual(planned.map(p=>p.sha256),[geometryRevision]);
});

test('all 1,001 reference samples and both sides of sub-key transitions',()=>{
  const list=Array.from({length:25},(_,i)=>i);
  function pick(t:number) {
    const pose=visualPose('scm'+t.toFixed(3),t);
    assert.ok(pose && 'angles' in pose);
    const result=[...pose.angles(list),...pose.clearance(list)];
    assert.deepEqual(pose.samples(list),[]);
    return result;
  }
  for(let i=0;i<=1000;i++){
    assert.deepEqual(pick(i/1000),i<=75?[13,19]:i<=223?[13,13]:i<=312?[4,24]:
      i<=776?[2,22]:i<=956?[2,21]:[0,24]);
  }
  assert.deepEqual(pick(.0758),[13,19]);
  assert.deepEqual(pick(.076),[13,13]);
  assert.equal(visualPose('scm0.100',.2),undefined);
  assert.equal(visualPose('scm0.100'),undefined);
  const pose=visualPose('main');
  assert.ok(pose&&'angles' in pose);
  const empty:any[]=[];
  assert.equal(pose.angles(empty),empty);
  assert.equal(pose.clearance(empty),empty);
  assert.equal(pose.samples(list),list);
});

test('a blocked contact hint falls through to every original candidate in order',()=>{
  const p=visualPose('Submandibular_gland_r');
  assert.ok(p&&'directions' in p);
  const dirs=Array.from({length:24},(_,i)=>i);
  const points=Array.from({length:30},(_,i)=>i);
  assert.equal(p.directions(dirs,29),dirs);
  assert.equal(p.points(points),points);
  const order=p.directions(dirs,points.length);
  assert.equal(order[0],17);
  assert.deepEqual(p.points(points),[19]);
  assert.equal(p.maximum,1);
  assert.deepEqual(order.slice(1),dirs);
  for(const _ of order.slice(1)){
    assert.equal(p.points(points),points);
    assert.equal(p.maximum,0);
  }
  assert.equal(visualPose('unreviewed'),undefined);
});
