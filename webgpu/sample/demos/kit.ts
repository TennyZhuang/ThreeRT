import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export interface Demo {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  exposure: number;
  bloom: number;
  aoRadius: number;
  lightRadius: number;
  reflectionBounces?: 1 | 2;
  duration: number;
  still: number;
  update(time: number, dt: number, keys: number): void;
}

export type Vec = [number, number, number];
export const box = new THREE.BoxGeometry();
export const cylinder = new THREE.CylinderGeometry(1, 1, 1, 96);

export function metal(color: number, roughness = 0.35, metalness = 0.3) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness });
}

export function lit(color: number, power = 1) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power) });
}

export function sun(scene: THREE.Scene, color: number, strength: number, at: Vec, radius = 16) {
  const light = new THREE.DirectionalLight(color, strength);
  light.position.set(...at);
  light.castShadow = true;
  light.shadow.mapSize.set(1536, 1536);
  Object.assign(light.shadow.camera, { top: radius, right: radius, bottom: -radius, left: -radius, near: 0.1, far: 80 });
  light.shadow.camera.updateProjectionMatrix();
  light.shadow.normalBias = 0.014;
  scene.add(light);
  return light;
}

/** Batch static pieces by geometry and material. Animate their parent in
 * three.js. The native pass uses one BLAS for all copies of each geometry. */
export class Batch {
  private pieces = new Map<THREE.BufferGeometry, Map<THREE.Material, THREE.Matrix4[]>>();
  private part = new THREE.Object3D();

  add(geometry: THREE.BufferGeometry, material: THREE.Material, pos: Vec, size: Vec, rotation: Vec = [0, 0, 0]) {
    const object = this.part;
    object.position.set(...pos);
    object.scale.set(...size);
    object.rotation.set(...rotation);
    object.updateMatrix();
    let materials = this.pieces.get(geometry);
    if (!materials) this.pieces.set(geometry, materials = new Map());
    let instances = materials.get(material);
    if (!instances) materials.set(material, instances = []);
    instances.push(object.matrix.clone());
  }

  box(material: THREE.Material, pos: Vec, size: Vec, rotation?: Vec) {
    this.add(box, material, pos, size, rotation);
  }

  build(parent: THREE.Object3D, merge = false) {
    const group = new THREE.Group();
    for (const [geometry, materials] of this.pieces) {
      for (const [material, matrices] of materials) {
        // Merging trades fewer TLAS entries for larger bounding boxes.
        // Keep both paths for a matched measurement on rigid assemblies.
        const mesh = merge
          ? new THREE.Mesh(mergeGeometries(matrices.map(m => geometry.clone().applyMatrix4(m))), material)
          : new THREE.InstancedMesh(geometry, material, matrices.length);
        if (mesh instanceof THREE.InstancedMesh) matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
        mesh.castShadow = mesh.receiveShadow = !(material as THREE.MeshBasicMaterial).isMeshBasicMaterial;
        group.add(mesh);
      }
    }
    parent.add(group);
    return group;
  }
}
