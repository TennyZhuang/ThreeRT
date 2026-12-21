import * as T from "three/webgpu";
import { ivec2, outputStruct, screenCoordinate, screenUV, texture, textureLoad, uniform, vec4 } from "three/tsl";

// Only redirect attachments whose meaning survives a nearest-texel resolve.
// Never alias an external depth texture or invent a location for the HDR output.
export function canResolveAttachments(target: T.RenderTarget, mrt: boolean) {
  if (!mrt && target.textures.length !== 1) return false;
  if (target.stencilBuffer || target.samples > 1 || target.depth !== 1 || target.scissorTest) return false;
  const depth = target.depthTexture;
  if (depth && (!target.depthBuffer || depth.format !== T.DepthFormat || depth.compareFunction ||
      depth.renderTarget !== target)) return false;
  const names = new Set<string>();
  for (const t of target.textures) {
    if (t.format !== T.RGBAFormat || t.internalFormat || t.generateMipmaps ||
        (t.type !== T.HalfFloatType && t.type !== T.UnsignedByteType && t.type !== T.FloatType) ||
        (t.colorSpace && t.colorSpace !== T.LinearSRGBColorSpace)) return false;
    if (mrt && (!t.name || names.has(t.name))) return false;
    names.add(t.name);
  }
  const color = mrt ? target.textures.find(t => t.name === "output") : target.texture;
  return color?.type === T.HalfFloatType;
}

// One draw restores every color location and the application depth attachment.
// Only beauty is temporally reconstructed. Blending mask IDs or depth across a
// discontinuity would create values that the scene never wrote.
export class AttachmentResolve {
  readonly input: T.RenderTarget;
  readonly color: T.Texture;
  private readonly size = uniform(new T.Vector2());
  private readonly material = new T.NodeMaterial();
  private readonly quad = new T.QuadMesh(this.material);

  private readonly displaySize = uniform(new T.Vector2());
  private readonly output: T.StorageTexture;
  private readonly resolved: T.TextureNode;
  private display?: { material:T.NodeMaterial; quad:T.QuadMesh };

  constructor(target: T.RenderTarget, output: T.StorageTexture) {
    this.output = output;
    this.resolved = texture(output);
    const input = this.input = target.clone();
    this.color = input.textures.find(t => t.name === "output") ?? input.texture;
    const coord = ivec2(screenUV.mul(this.size));
    const colors = input.textures.map(t => t === this.color
      ? vec4(this.resolved.load(ivec2(screenUV.mul(this.displaySize))).rgb,textureLoad(t,coord).a)
      : textureLoad(t,coord));
    const material = this.material;
    material.fragmentNode = colors.length === 1 ? colors[0] : outputStruct(...colors);
    material.depthTest = material.depthWrite = !!input.depthTexture;
    material.depthFunc = T.AlwaysDepth;
    if (input.depthTexture) material.depthNode = textureLoad(input.depthTexture,coord).x;
  }

  matches(target: T.RenderTarget) {
    const {input} = this;
    return input.depthBuffer === target.depthBuffer &&
      input.depthTexture?.type === target.depthTexture?.type &&
      input.textures.length === target.textures.length &&
      input.textures.every((t,i) => t.name === target.textures[i].name && t.type === target.textures[i].type);
  }

  present(renderer: T.WebGPURenderer, display?: T.RenderTarget, resolved: T.Texture = this.output) {
    this.resolved.value = resolved;
    this.displaySize.value.set(resolved.width,resolved.height);
    this.size.value.set(this.input.width,this.input.height);
    const mrt = renderer.getMRT();
    try {
      renderer.setMRT(null);
      this.quad.render(renderer);
      if (display) {
        // Keep the application's MRT and depth at their requested size.
        // Providers reconstruct RGB only. Alpha still comes from the scene.
        if (!this.display) {
          const material = new T.NodeMaterial();
          material.fragmentNode = vec4(textureLoad(this.output,ivec2(screenCoordinate)).rgb,
            textureLoad(this.color,ivec2(screenUV.mul(this.size))).a);
          this.display = { material, quad: new T.QuadMesh(material) };
        }
        const target = renderer.getRenderTarget();
        try {
          renderer.setRenderTarget(display);
          this.display.quad.render(renderer);
        } finally {
          renderer.setRenderTarget(target);
        }
      }
    } finally {
      renderer.setMRT(mrt);
    }
  }

  dispose() {
    this.display?.material.dispose();
    this.material.dispose();
    this.input.dispose();
  }
}
