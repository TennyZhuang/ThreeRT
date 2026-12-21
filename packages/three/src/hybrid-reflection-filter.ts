// The auxiliary history follows the radiance sample, not necessarily the
// receiver. Pack a log mean, standard deviation, age and last acceptance in
// one word. The signed HDR signal itself stays in the original FP16 texture.
export const reflectionStateBinding = 91;

export const reflectionMoments = /* wgsl */ `
struct ReflectionMoments {
  mean: f32,
  variance: f32,
  age: f32,
  confidence: f32,
}

fn unpackMoments(bits: u32) -> ReflectionMoments {
  let sigma = f32((bits >> 11u) & 1023u) * (11.0/1023.0);
  return ReflectionMoments(f32(bits & 2047u) * (22.0/2047.0), sigma*sigma,
    f32((bits >> 21u) & 63u), f32(bits >> 27u) / 31.0);
}

fn packMoments(m: ReflectionMoments) -> u32 {
  return u32(round(saturate(m.mean/22.0)*2047.0)) |
    (u32(round(saturate(sqrt(max(0.0,m.variance))/11.0)*1023.0)) << 11u) |
    (u32(m.age) << 21u) | (u32(round(saturate(m.confidence)*31.0)) << 27u);
}
`;

export const reflectionTemporal = /* wgsl */ `
${reflectionMoments}
@group(0) @binding(${reflectionStateBinding}) var oldMoments: texture_2d<u32>;
@group(0) @binding(${reflectionStateBinding+1}) var newMoments: texture_storage_2d<r32uint,write>;

struct ReflectionHistory {
  color: vec4f,
  moments: ReflectionMoments,
  pixel: vec2i,
  weight: f32,
  confidence: f32,
}

fn reflectionEnergy(rgb: vec3f) -> f32 {
  // A 1/64 floor preserves relative differences in dim linear lighting.
  // log2(1 + 64 * maxFiniteFP16) fits in 22 stops.
  return log2(1.0 + 64.0*dot(abs(rgb),vec3f(0.2126,0.7152,0.0722)));
}

// A lobe mixes several distances. A single hit/miss transition is a
// disocclusion on a mirror, but the expected sampling noise on a rough wall.
fn hitConfidence(hit: f32, old: f32, rough: f32) -> f32 {
  // Treat hit distances as geometric evidence only while the lobe is
  // narrow enough to track a single feature across the pixel footprint.
  let broad = smoothstep(MIRROR_WIDTH,0.13,rough);
  let gap = abs(hit-old)/max(0.01,max(hit,old));
  return mix(1.0-smoothstep(0.08,0.28,gap),1.0,broad);
}

fn reflectionSample(p: vec2i, q: vec2i, mirror: vec3f, rough: f32, age: f32, speed: f32) -> ReflectionHistory {
  var history: ReflectionHistory;
  history.pixel = q;
  if (mirror.z <= 0.0 || rough < 0.0 || age < 2.0) { return history; }
  let hit = textureLoad(specularIn,p,0).w;
  let surface = textureLoad(previousSpecular,q,0);
  let receiver = unpackMoments(textureLoad(oldMoments,q,0).x);
  let valid = hitConfidence(hit,surface.w,rough)*step(1.0,receiver.age);
  var confidence = valid;
  history.color = surface;
  history.moments = receiver;
  let delta = length(mirror.xy-vec2f(q));
  if (delta > 0.01) {
    // mirrorHistory validated the virtual point against the old receiver,
    // normal, hit distance and material. Blend radiance, never coordinates.
    let k = vec2i(floor(mirror.xy+0.5));
    let image = previousReflection(mirror.xy,k,textureLoad(previousSpecular,k,0));
    let other = unpackMoments(textureLoad(oldMoments,k,0).x);
    let support = hitConfidence(hit,image.w,rough)*step(1.0,other.age);
    let preference = 1.0-smoothstep(MIRROR_WIDTH,0.20,rough);
    let a = valid*(1.0-preference);
    let b = support*preference;
    confidence = a+b;
    let t = b/max(confidence,1e-6);
    history.color = mix(surface,image,t);
    if (t >= 0.5) { history.pixel = k; history.moments = other; }
    let gap = receiver.mean-other.mean;
    history.moments.mean = mix(receiver.mean,other.mean,t);
    history.moments.variance = mix(receiver.variance,other.variance,t)+t*(1.0-t)*gap*gap;
  }
  // Rebuild trust after disocclusion even if the surface has been visible
  // for many frames. Keep the existing subpixel allowance for a warm grid.
  let count = min(age,history.moments.age+1.0);
  let stable = 1.0-smoothstep(0.2,5.0,speed);
  let extra = select(0.0,0.5,reflectionStride==2)*stable*smoothstep(4.0,10.0,count);
  history.confidence = confidence;
  let noise = smoothstep(0.04,0.35,sqrt(history.moments.variance));
  let allowance = smoothstep(MIRROR_WIDTH,0.18,rough)*stable*noise*smoothstep(3.0,8.0,count);
  let base = min(mirror.z,1.0-(1.0-extra)/max(count,1.0));
  // Limit the extension to one additional history window. For a short
  // user-selected history, keep convergence fast even with noisy input.
  let ceiling = min(0.98,1.0-0.25/count);
  history.weight = confidence*mix(base,max(base,ceiling),allowance);
  return history;
}

fn updateReflection(p: vec2i, h: ReflectionHistory, age: f32, acceptance: f32, rough: f32) {
  // Resolve clears all four channels for unlit objects as well as sky.
  // Zero roughness alone also occurs on valid custom mirrors.
  if (rough < 0.0 || (rough == 0.0 && (textureLoad(depth,p,0) >= 1.0 || receiver(p).w < 0.0))) {
    textureStore(newMoments,p,vec4u(0));
    return;
  }
  let energy = reflectionEnergy(textureLoad(specularIn,p,0).rgb);
  let confidence = h.confidence*acceptance;
  let weight = h.weight*acceptance;
  let diff = energy-h.moments.mean;
  // Weighted central second moment. The between-means term keeps changes
  // visible without subtracting nearly equal squares in bright highlights.
  let variance = weight*(h.moments.variance+(1.0-weight)*diff*diff);
  let count = min(age,1.0+round(h.moments.age*confidence));
  let m = ReflectionMoments(mix(energy,h.moments.mean,weight),variance,count,confidence);
  textureStore(newMoments,p,vec4u(packMoments(m)));
}
`;

// Filter only the displayed estimate. The input is the temporal result
// copied into history before this dispatch, so the footprint cannot grow
// through feedback. The guide and moments now refer to the current frame.
export const reflectionSpatial = (guide: boolean) => /* wgsl */ `
@compute @workgroup_size(8,8)
fn filterReflections(@builtin(global_invocation_id) gid: vec3u) {
  let size = textureDimensions(previousSpecular);
  if (any(gid.xy >= size)) { return; }
  let p = vec2i(gid.xy);
  let center = textureLoad(previousSpecular,p,0);
  let rough = textureLoad(diffuseIn,p,0).a;
  let state = unpackMoments(textureLoad(oldMoments,p,0).x);
  let broad = smoothstep(MIRROR_WIDTH,0.30,rough);
  let cold = 1.0-smoothstep(1.0,5.0,state.age);
  let noise = smoothstep(0.035,0.35,sqrt(state.variance));
  let strength = broad*max(cold,noise*(1.0-0.20*state.confidence));
  if (strength < 0.02 || state.age == 0.0 || (center.w <= 0.0 && rough < 0.2)) {
    textureStore(specularOut,p,center);
    return;
  }

  let surface = textureLoad(oldGuide,p,0);
  let face = decodeOct(unpack2x16snorm(surface.y));
  let pos = unproject(p,size,bitcast<f32>(surface.x));
  let tolerance = max(1e-5,abs(pos.w)*length(params.worldFromClip[1].xyz)/f32(size.y));
  var sum = center.rgb;
  var total = 1.0;
  // The initial resolve has already averaged adjacent ray cells. Sample
  // across a cell for high-variance rough lobes, within it for glossy ones.
  // Keep the tap positions stable as estimated variance fluctuates.
  let span = 1+i32(round(broad*f32(reflectionStride)));
  let taps = select(4,8,strength > 0.35);
  for (var i = 0; i < taps; i++) {
    let d = array<vec2i,8>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1),
      vec2i(-1,1),vec2i(1,1),vec2i(-1,-1),vec2i(1,-1))[i];
    let q = p+d*span;
    if (any(q < vec2i(0)) || any(q >= vec2i(size))) { continue; }
    let other = textureLoad(oldGuide,q,0);
    if (surface.z != other.z${guide ? " || !sameReflection(surface.w,other.w)" : ""}) { continue; }
    let n = decodeOct(unpack2x16snorm(other.y));
    let delta = unproject(q,size,bitcast<f32>(other.x)).xyz-pos.xyz;
    if (dot(n,face) < 0.975 || max(abs(dot(n,delta)),abs(dot(face,delta))) > tolerance) { continue; }
    let c = textureLoad(previousSpecular,q,0);
    let gap = abs(rough-textureLoad(diffuseIn,q,0).a);
    // A broad lobe often alternates between hits and misses. A binary
    // gate here makes the whole filter shimmer. Preserve a true depth
    // boundary when both taps hit and fade in miss support with width.
    let bothHit = min(center.w,c.w) > 0.0;
    let hitGap = select(0.0,abs(center.w-c.w)/max(0.01,max(center.w,c.w)),bothHit);
    if (gap > 0.08 || hitGap > 0.3) { continue; }
    let support = select(smoothstep(0.20,0.34,rough),1.0,bothHit);
    // Measure chromatic contrast in the signed signal. Never clamp away
    // negative corrections to the environment, or smooth away a hard edge.
    let contrast = length(center.rgb-c.rgb)/(0.03+length(center.rgb)+length(c.rgb));
    let range = 1.0-smoothstep(0.10,0.40+0.35*noise,contrast);
    let kernel = select(0.60,0.30*smoothstep(0.35,0.8,strength),i >= 4);
    let w = strength*support*range*kernel*exp2(-250.0*gap*gap-32.0*hitGap*hitGap);
    total += w;
    sum += c.rgb*w;
  }
  textureStore(specularOut,p,vec4f(sum/total,center.w));
}
`;
