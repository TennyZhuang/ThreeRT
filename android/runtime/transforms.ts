// Memoize Object3D local matrix composition when position, quaternion and
// scale are bit-identical to the last composed state, and stamp matrixWorld
// updates with a monotonic integer so projection and static batching skip
// 16-float comparisons on stationary subtrees.
const installed = new WeakSet<object>();

export function installTransforms(meshOrObjProto: any, boot: any) {
  if (!meshOrObjProto || boot?.tune === 'stock' || boot?.tune === 'bridge') return;
  let proto = meshOrObjProto;
  while (proto && !Object.hasOwn(proto, 'updateMatrixWorld')) proto = Object.getPrototypeOf(proto);
  if (!proto || installed.has(proto) || typeof proto.updateMatrix !== 'function' ||
      typeof proto.updateMatrixWorld !== 'function' || typeof proto.updateWorldMatrix !== 'function') return;
  installed.add(proto);
  const baseUpdateMatrix = proto.updateMatrix;

  function syncLocal(obj: any): void {
    if (obj.pivot !== null || obj.updateMatrix !== baseUpdateMatrix) {
      obj.updateMatrix();
      return;
    }
    const p = obj.position, q = obj.quaternion, sc = obj.scale, me = obj.matrix?.elements;
    if (!p || !q || !sc || !me) {
      obj.updateMatrix();
      return;
    }
    let s: Float64Array | undefined = obj.__trtTRS;
    const px = p.x, py = p.y, pz = p.z;
    const qx = q._x, qy = q._y, qz = q._z, qw = q._w;
    const sx = sc.x, sy = sc.y, sz = sc.z;
    if (s !== undefined &&
        s[0] === px && s[1] === py && s[2] === pz &&
        s[3] === qx && s[4] === qy && s[5] === qz && s[6] === qw &&
        s[7] === sx && s[8] === sy && s[9] === sz &&
        s[10] === me[0] && s[11] === me[5] && s[12] === me[10] &&
        s[13] === me[12] && s[14] === me[13] && s[15] === me[14]) {
      return;
    }
    baseUpdateMatrix.call(obj);
    if (s === undefined) obj.__trtTRS = s = new Float64Array(16);
    s[0] = px; s[1] = py; s[2] = pz;
    s[3] = qx; s[4] = qy; s[5] = qz; s[6] = qw;
    s[7] = sx; s[8] = sy; s[9] = sz;
    s[10] = me[0]; s[11] = me[5]; s[12] = me[10];
    s[13] = me[12]; s[14] = me[13]; s[15] = me[14];
  }

  proto.updateMatrixWorld = function (this: any, force?: boolean) {
    if (this.matrixAutoUpdate) syncLocal(this);
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.matrixWorldAutoUpdate === true) {
        if (this.parent === null) this.matrixWorld.copy(this.matrix);
        else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
        this.__trtWorldVer = ((this.__trtWorldVer | 0) + 1) | 0;
      }
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = this.children;
    for (let i = 0, l = children.length; i < l; i++) {
      children[i].updateMatrixWorld(force);
    }
  };

  proto.updateWorldMatrix = function (this: any, updateParents?: boolean, updateChildren?: boolean, force = false) {
    const parent = this.parent;
    if (updateParents === true && parent !== null) {
      parent.updateWorldMatrix(true, false);
    }
    if (this.matrixAutoUpdate) syncLocal(this);
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.matrixWorldAutoUpdate === true) {
        if (this.parent === null) this.matrixWorld.copy(this.matrix);
        else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
        this.__trtWorldVer = ((this.__trtWorldVer | 0) + 1) | 0;
      }
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    if (updateChildren === true) {
      const children = this.children;
      for (let i = 0, l = children.length; i < l; i++) {
        children[i].updateWorldMatrix(false, true, force);
      }
    }
  };
}
