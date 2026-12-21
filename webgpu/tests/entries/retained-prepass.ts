// Keep opaque receivers on both sides of a cutout to exercise interleaved
// bundle and ordinary draws. Every mutation also runs without retention.
import * as T from "three/webgpu";

const renderer = new T.WebGPURenderer();
await renderer.init();
renderer.setSize(innerWidth, innerHeight);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(50, innerWidth / innerHeight, .1, 30);
camera.position.set(0, 2.5, 6);
camera.lookAt(0, .5, 0);
const sun = new T.DirectionalLight(0xffeedd, 3);
sun.position.set(1, 3, 2);
sun.castShadow = true;
scene.add(sun, new T.HemisphereLight(0xddeeff, 0x664433, .5));

const box = new T.BoxGeometry();
const floor = new T.Mesh(new T.PlaneGeometry(12, 8), new T.MeshStandardMaterial({ metalness: .72, roughness: .12 }));
floor.rotation.x = -Math.PI / 2;
const left = new T.Mesh(box, new T.MeshStandardMaterial({ color: 0xce3311 }));
left.position.set(-1.5, .55, 0);
const middle = new T.Mesh(box, new T.MeshStandardMaterial({ color: 0x75cc66, alphaTest: .5 }));
middle.position.y = .55;
const batch = new T.InstancedMesh(box.toNonIndexed(), new T.MeshStandardMaterial({ color: 0x3366ff }), 2);
const pose = new T.Matrix4();
batch.setMatrixAt(0, pose.makeTranslation(1.5, .55, 0));
batch.setMatrixAt(1, pose.makeTranslation(1.5, 1.6, 0));

for (const [order, object] of [floor, left, middle, batch].entries()) {
  object.renderOrder = order;
  object.castShadow = object !== floor;
  object.receiveShadow = true;
  scene.add(object);
}

let frame = 0;
renderer.setAnimationLoop(() => {
  camera.position.x = Math.sin(frame * .08);
  camera.lookAt(0, .6, 0);
  switch (frame++) {
    case 4: left.position.z = .6; break;
    case 5: left.scale.x = -1; break;
    case 6: middle.material.opacity = .1; break;
    case 7: batch.count = 1; break;
    case 8: floor.material.roughness = .8; break;
    case 9: batch.count = 2; break;
    case 10:
      batch.setMatrixAt(1, pose.makeTranslation(1.25, 1.3, .7));
      batch.instanceMatrix.needsUpdate = true;
      break;
    case 11: left.geometry = box.clone(); left.geometry.translate(.3, 0, 0); break;
    case 12: left.geometry.setDrawRange(0, 12); break;
    case 13: left.geometry.setDrawRange(0, Infinity); break;
    case 14: left.geometry.dispose(); break;
    case 15: left.visible = false; break;
    case 16: left.visible = true; left.renderOrder = 5; break;
    case 17: left.material.side = T.DoubleSide; break;
    case 18: middle.material.opacity = 1; break;
    case 19: left.geometry.translate(0, .3, 0); break;
    case 20: {
      const position = left.geometry.getAttribute("position").clone();
      for (let i = 0; i < position.count; i++) position.setX(i, position.getX(i) - .25);
      left.geometry.setAttribute("position", position);
      break;
    }
  }
  renderer.render(scene, camera);
});
