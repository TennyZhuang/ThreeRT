// Inventory the 29 concrete material classes with a WebGPU path.
// Keep this a normal Three application. Extra draw is the reference floor.
import * as T from "three/webgpu";
import { float, vec3 } from "three/tsl";
import { Line2 } from "three/addons/lines/webgpu/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { materialSamples } from "./material-samples.ts";

const {add,render} = await materialSamples(`r${T.REVISION} material catalog`);
const points = [new T.Vector3(-.53,-.34,0),new T.Vector3(.07,.26,0),new T.Vector3(.56,-.19,0)];
for (const m of [new T.LineBasicMaterial(),new T.LineBasicNodeMaterial(),
  new T.LineDashedMaterial(),new T.LineDashedNodeMaterial()]) {
  const line = new T.Line(new T.BufferGeometry().setFromPoints(points),m);
  line.computeLineDistances();
  add(line,m);
}
const path = new LineGeometry();
path.setPositions(points.flatMap(p=>p.toArray()));
const wide = new T.Line2NodeMaterial({linewidth:6,alphaToCoverage:false});
add(new Line2(path,wide),wide);
for (const m of [new T.SpriteMaterial({color:0xff8173}),new T.SpriteNodeMaterial({color:0x6bc8df})]) {
  add(new T.Sprite(m),m);
}
for (const m of [new T.PointsMaterial(),new T.PointsNodeMaterial()]) {
  add(new T.Points(new T.BufferGeometry().setFromPoints(points),m),m);
}
const volume = new T.VolumeNodeMaterial();
volume.steps = 8;
volume.offsetNode = float(.5);
volume.scatteringNode = ()=>vec3(.45,.08,.03);
Object.assign(volume,{scatteringEmissiveNode:()=>vec3(.56,1,.4)});
add(new T.Mesh(new T.BoxGeometry(1.3,1.1,1.2),volume),volume);

await render();
