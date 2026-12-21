// Resolve the main HDR image in output space. The hybrid reprojection
// pass already validated object identity, depth, normals and local lighting.
// Its motion is in unjittered input pixels and its z channel is history age.
const code = /* wgsl */ `
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var motion: texture_2d<f32>;
@group(0) @binding(2) var history: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;
@group(0) @binding(4) var outputImage: texture_storage_2d<rgba16float,write>;
@group(0) @binding(5) var<uniform> params: vec4f;

@compute @workgroup_size(8,8)
fn upscale(@builtin(global_invocation_id) gid: vec3u) {
  let outputSize = textureDimensions(outputImage);
  if (any(gid.xy >= outputSize)) { return; }
  let size = vec2f(textureDimensions(scene));
  let uv = (vec2f(gid.xy) + 0.5) / vec2f(outputSize);
  let pos = uv * size - params.xy;
  let center = vec2i(floor(pos));
  let last = vec2i(size) - 1;
  let v = textureLoad(motion, clamp(center, vec2i(0), last), 0);
  let oldUV = uv + v.xy / size;

  // Preserve the energy of bright emitters before application bloom.
  // Reconstruct missing samples from the neighbouring linear HDR values.
  var mean = vec3f(0);
  var second = vec3f(0);
  var sum = vec4f(0);
  var total = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let p = center + vec2i(i,j);
      let c = textureLoad(scene,clamp(p,vec2i(0),last),0);
      let rgb = c.rgb;
      let d = vec2f(p) + 0.5 - pos;
      let weight = max(0.0, 1.0 - abs(d.x)) * max(0.0, 1.0 - abs(d.y));
      mean += rgb;
      second += rgb * rgb;
      sum += vec4f(rgb,c.a) * weight;
      total += weight;
    }
  }
  mean /= 9.0;
  let now = sum / total;
  var result = now.rgb;
  // At exactly 2x, each phase samples one of four output pixel centres.
  // On an unchanged view those samples can be kept between visits. A
  // changing view instead uses per-surface validation and motion vectors.
  let interleaved = all(outputSize == textureDimensions(scene) * 2u);
  let still = interleaved && params.w > 0.0;
  if (params.z > 0.0 && (still || v.z > 1.0) && all(oldUV >= vec2f(0)) && all(oldUV < vec2f(1))) {
    let old = textureSampleLevel(history,linearSampler,select(oldUV,uv,still),0.0);
    let sigma = sqrt(max(second / 9.0 - mean*mean, vec3f(0)));
    let speed = saturate(length(v.xy) * 0.12);
    let width = sigma * mix(2.0,1.25,speed) + 0.003;
    let bounded = clamp(old.rgb, min(now.rgb,mean-width), max(now.rgb,mean+width));
    let delta = length(old.rgb-bounded) / (0.1 + max(length(old.rgb),length(now.rgb)));
    let reactive = saturate(delta + 2.0 * abs(old.a-now.a));
    let distance = length(pos - (vec2f(center) + 0.5));
    let nearSample = 1.0 - smoothstep(0.05,0.5,distance);
    let trust = min(1.0-1.0/v.z, mix(0.95,0.62,speed)) * (1.0-reactive);
    result = mix(now.rgb,bounded,trust * (1.0 - 0.35*nearSample));
    if (still) {
      // Refresh every pixel within four frames, including thin silhouette
      // features that fail a nearest low-resolution depth comparison.
      result = select(old.rgb,mix(now.rgb,old.rgb,0.32*(1.0-reactive)),nearSample > 0.99);
    }
  }
  textureStore(outputImage, gid.xy, vec4f(result,now.a));
}
`;

export class TemporalUpscale {
  private readonly pipeline: GPUComputePipeline;
  private readonly constants: GPUBuffer;
  private readonly sampler: GPUSampler;
  private readonly device: GPUDevice;
  private readonly params = new Float32Array(4);
  private history?: GPUTexture;
  private group?: GPUBindGroup;
  private color?: GPUTexture;
  private motion?: GPUTexture;
  private output?: GPUTexture;

  constructor(device: GPUDevice) {
    this.device = device;
    this.pipeline = device.createComputePipeline({
      label: "Temporal HDR reconstruction", layout: "auto",
      compute: { module: device.createShaderModule({code}), entryPoint: "upscale" },
    });
    this.constants = device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.sampler = device.createSampler({minFilter:"linear",magFilter:"linear"});
  }

  resolve(color: GPUTexture, motion: GPUTexture, output: GPUTexture, dx: number, dy: number, reset: boolean, stationary: boolean) {
    const {device, params} = this;
    const {width,height} = output;
    if (output !== this.output) {
      this.history?.destroy();
      this.history = device.createTexture({size:[width,height],format:"rgba16float",
        usage:GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
      reset = true;
    }
    if (!this.group || output !== this.output || motion !== this.motion || color !== this.color) {
      this.group = device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:color.createView()}, {binding:1,resource:motion.createView()},
        {binding:2,resource:this.history!.createView()}, {binding:3,resource:this.sampler},
        {binding:4,resource:output.createView()}, {binding:5,resource:{buffer:this.constants}},
      ]});
      this.color = color;
      this.motion = motion;
      this.output = output;
    }
    params[0] = dx;
    params[1] = dy;
    params[2] = reset ? 0 : 1;
    params[3] = stationary ? 1 : 0;
    device.queue.writeBuffer(this.constants, 0, params);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0,this.group);
    pass.dispatchWorkgroups(Math.ceil(width/8), Math.ceil(height/8));
    pass.end();
    encoder.copyTextureToTexture({texture:output},{texture:this.history!},[width,height]);
    device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this.constants.destroy();
    this.history?.destroy();
    this.group = undefined;
    this.color = this.motion = this.output = undefined;
  }
}
