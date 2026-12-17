// Optional probe. Keep the shadowed and projected lights in the fragment
// shader. Smooth opaque surfaces can interpolate the sum of unshadowed
// local irradiance, before applying texture/detail and the diffuse BRDF.
export function vertexLights(model: any, material: any, stats: { varying: number; lights: number }) {
  if (
    material.flatShading ||
    material.side !== 0 ||
    material.normalNode ||
    material.normalMap ||
    material.bumpMap ||
    model.specular !== false
  )
    return;
  const direct = model.direct,
    indirect = model.indirect;
  let total: any, brdf: any;
  model.direct = function (data: any, b: any) {
    const light = data.lightNode?.light;
    if (
      !(light?.isPointLight || light?.isSpotLight) ||
      light.castShadow ||
      light.map ||
      light.colorNode ||
      light.iesMap ||
      !b.geometry?.attributes?.normal ||
      b.isFlatShading?.()
    )
      return direct.call(this, data, b);
    let term: any;
    direct.call(
      this,
      {
        ...data,
        reflectedLight: {
          directDiffuse: {
            addAssign(t: any) {
              term = t;
            },
          },
        },
      },
      b,
    );
    if (term?.op !== '*' || !term.aNode?.toVarying || !term.bNode?.isNode)
      return data.reflectedLight.directDiffuse.addAssign(term);
    total = total ? total.add(term.aNode) : term.aNode;
    brdf = term.bNode;
    stats.lights++;
  };
  model.indirect = function (b: any) {
    if (total) {
      b.context.reflectedLight.directDiffuse.addAssign(total.toVarying().mul(brdf));
      total = null;
      stats.varying++;
    }
    return indirect.call(this, b);
  };
}
