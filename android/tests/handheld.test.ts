import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hudUpdater} from '../runtime/handheld.ts';

test('HUD paint uses latest values, keeps input immediate, and never replays missed ticks',()=>{
  let now=10;
  const calls:number[]=[];
  const draw=hudUpdater((value:number)=>{calls.push(value);},10,()=>now);
  assert.ok(draw(1));
  now=30;assert.equal(draw(2),false);
  now=110;draw(3);
  now=5010;draw(4);
  now=5011;draw(5);
  draw.invalidate();draw(6);
  now=0;draw(7);
  assert.deepEqual(calls,[1,3,4,6,7]);
  for(const bad of [0,-1,Infinity,NaN,241])assert.throws(()=>hudUpdater(()=>{},bad),RangeError);
});
