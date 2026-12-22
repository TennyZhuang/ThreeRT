// Check value-dependent behavior separately from the class inventory.
// Screen-space and custom depth expressions intentionally exercise diagnostics.
import * as T from "three/webgpu";
import { float, positionLocal, screenUV, uv, vec3, vec4 } from "three/tsl";
import { materialSamples } from "./material-samples.ts";

const { addSphere:add, render } = await materialSamples(`r${T.REVISION} material parameters`);
const local = new T.NodeMaterial();
local.fragmentNode = vec4(uv(),.35,1);
add(local,"NodeMaterial local UV");
const screen = new T.NodeMaterial();
screen.fragmentNode = vec4(screenUV,.35,1);
add(screen,"NodeMaterial screenUV");
const color = new T.NodeMaterial();
color.colorNode = vec3(uv(),.4);
add(color,"NodeMaterial color");
add(new T.MeshStandardMaterial({wireframe:true}),"wireframe");
add(new T.MeshStandardMaterial({alphaHash:true,opacity:.3}),"alphaHash");
add(new T.MeshStandardMaterial({alphaToCoverage:true,alphaTest:.4}),"alphaToCoverage");
const depth = new T.MeshStandardNodeMaterial();
depth.depthNode = float(.9);
add(depth,"custom depthNode");
const position = new T.MeshStandardNodeMaterial();
position.positionNode = positionLocal.mul(1.02);
add(position,"local positionNode");
const projected = new T.MeshStandardNodeMaterial();
projected.colorNode = vec3(screenUV,.62);
add(projected,"standard screen UV");
const mapped = new T.MeshStandardNodeMaterial();
mapped.colorNode = vec3(uv(),.62);
add(mapped,"standard local UV");
add(new T.MeshBasicMaterial({transparent:true,blending:T.CustomBlending,
  blendEquation:T.ReverseSubtractEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor}),"custom reverse blend");
add(new T.MeshPhysicalMaterial({transmission:.9,thickness:.4}),"transmission glass");
add(new T.MeshStandardMaterial({transparent:true,opacity:.4}),"alpha blend");
await render();
