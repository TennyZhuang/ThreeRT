import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DOMParser} from 'linkedom';
import {pick} from '../../runtime/dom/hit.ts';

// The game menu's touchpad lands where a finger would (runtime/hit.ts, dom.ts).
const html=`<html><body><canvas id="stage"></canvas>
  <div id="panel" data-action="close"><div id="shape" class="ball"></div><button id="play">Play</button></div>
  <button id="under">Under</button><div id="dialog"><button id="ok">OK</button></div></body></html>`;

function page(){
  const doc:any=new DOMParser().parseFromString(html,'text/html');
  const el=(id:string)=>doc.getElementById(id);
  const boxes=new Map<any,{left:number;top:number;right:number;bottom:number}>([
    [el('panel'),{left:0,top:0,right:400,bottom:200}],
    [el('shape'),{left:20,top:20,right:80,bottom:80}],
    [el('play'),{left:100,top:20,right:200,bottom:80}],
    [el('under'),{left:500,top:300,right:600,bottom:360}],
    [el('dialog'),{left:450,top:250,right:700,bottom:450}],
    [el('ok'),{left:520,top:400,right:620,bottom:440}],
  ]);
  return {doc,el,boxes,at:(x:number,y:number,covered=new Set<any>())=>pick(boxes.keys(),e=>boxes.get(e),x,y,covered)};
}

test('a div that listens for clicks is a press target, inside its container',()=>{
  const {el,at}=page();
  // Not a button: before it listens, a press goes to the container.
  assert.equal(at(50,50),el('panel'));
  el('shape').__trtPress=true;
  assert.equal(at(50,50),el('shape'));
  assert.equal(at(150,50),el('play'));
  assert.equal(at(300,150),el('panel'));
  assert.equal(at(900,500),undefined);
});

test('what the HUD reports covered is skipped, and a later element wins over an earlier one',()=>{
  const {el,at}=page();
  el('dialog').__trtPress=true;
  // The dialog comes later in the document: it is above the button it overlaps.
  assert.equal(at(550,330),el('dialog'));
  assert.equal(at(560,420),el('ok'));
  // Covered by something the HUD measured on top, or pointer-events turned off.
  assert.equal(at(560,420,new Set([el('ok')])),el('dialog'));
  el('play').style.pointerEvents='none';
  assert.equal(at(150,50),el('panel'));
});
