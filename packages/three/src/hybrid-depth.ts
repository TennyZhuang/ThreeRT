import * as THREE from "three/webgpu";
import { modelViewProjection, positionView, renderGroup, uniform, vec4 } from "three/tsl";

// One depth step immediately below 1.0 spans approximately
// far * (far / near - 1) * 2^-24 world units at the far plane. Leave
// ordinary depth alone when both projection and storage rounding together
// still fit inside the ray origin bias.
export function needsReversedDepth(camera: THREE.Camera, bias: number) {
  if (!(camera instanceof THREE.PerspectiveCamera) || camera.projectionMatrixInverse.elements[11] >= 0) return false;
  const step = camera.far * (camera.far / camera.near - 1) * 2 ** -24;
  return 2 * step >= bias;
}

// Compute the row for clip.w - clip.z before rounding the projection to
// f32. Subtracting the two clip coordinates on the GPU would already have
// lost the low bits we need to place distant ray origins on their receivers.
export function reverseRow(projection: THREE.Matrix4, row: THREE.Vector4) {
  const m = projection.elements;
  return row.set(m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]);
}

const z = uniform(new THREE.Vector4()).setGroup(renderGroup).onRenderUpdate(({ camera }, self) => {
  return reverseRow(camera!.projectionMatrix, self.value);
});

// Keep Three's vertex transforms, clipping, jitter and perspective divide.
// Only the internal geometry pass writes reversed depth.
const clip = modelViewProjection as THREE.Node<"vec4">;
export const reversedVertex = vec4(clip.xy, vec4(positionView, 1).dot(z), clip.w);

// The same transform undoes the reversal before unprojecting. Fold it into
// the inverse in double precision, including the camera translation.
export const reverseZ = new THREE.Matrix4().makeScale(1, 1, -1).setPosition(0, 0, 1);
