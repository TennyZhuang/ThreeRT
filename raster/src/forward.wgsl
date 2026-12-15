
// Interop layer for the TSL functions in materials.wgsl. Transform and light
// each vertex once. The fragment handles coverage, shadow, fog and transfer.
struct View {
    vp: mat4x4<f32>,
    shadow: mat4x4<f32>,
    depth: vec4<f32>,
    axis: vec4<f32>,
    sky: vec4<f32>,
    ground: vec4<f32>,
    sun: vec4<f32>,
    direct: vec4<f32>,
    fill: vec4<f32>,
    bounce: vec4<f32>,
    fog: vec4<f32>,
    display: vec4<f32>,
    bias: vec4<f32>,
    eye: vec4<f32>,
}
@group(0) @binding(0) var<uniform> frame: View;
// SHADOW_BINDINGS

struct Vert {
    @location(0) p: vec3<f32>,
    @location(1) n: vec4<f32>,
    @location(2) vc: vec4<f32>,
    @location(3) x: vec4<f32>,
    @location(4) y: vec4<f32>,
    @location(5) z: vec4<f32>,
    @location(6) nx: vec4<f32>,
    @location(7) ny: vec4<f32>,
    @location(8) nz: vec4<f32>,
    @location(9) color: vec4<f32>,
    @location(10) glow: vec4<f32>,
}
struct Surface {
    @builtin(position) pos: vec4<f32>,
    @location(0) diffuse: vec4<f32>,
    @location(1) key: vec4<f32>,
    @location(2) shadow: vec3<f32>,
}

@vertex fn vs(v:Vert) -> Surface {
    var s: Surface;
    let p = vec4<f32>(v.p,1.0);
    let world = vec4<f32>(dot(p,v.x),dot(p,v.y),dot(p,v.z),1.);
    var n = normalize(vec3<f32>(dot(v.n.xyz,v.nx.xyz),dot(v.n.xyz,v.ny.xyz),dot(v.n.xyz,v.nz.xyz)));
    let eye = normalize(frame.eye.xyz-world.xyz);
    if (v.color.w > 1.5 && dot(n, eye) < 0.) {
        n = -n;
    }
    s.pos = frame.vp * world;
    let base = v.color.rgb * (v.vc.rgb * v.vc.rgb);
    var ambient = base;
    var key = vec3<f32>(0.);
    if (v.color.w > 0.) {
        let diffuse = base * (1. - v.ny.w * 0.46);
        ambient = rtHemisphere(n,frame.axis.xyz,frame.sky.rgb,frame.ground.rgb,diffuse);
        ambient += rtDiffuse(n,frame.fill.xyz,frame.bounce.rgb,diffuse);
        key = rtDiffuse(n,frame.sun.xyz,frame.direct.rgb,diffuse);
        key += rtSpecular(n,frame.sun.xyz,eye,frame.direct.rgb,base,v.nx.w,v.ny.w);
    }
    s.diffuse = vec4<f32>(max(ambient+v.glow.xyz,vec3<f32>(0.)),dot(frame.depth,world));
    s.key = vec4<f32>(key, v.glow.w);
    let q = frame.shadow * vec4<f32>(world.xyz+n*frame.bias.x,1.);
    s.shadow = vec3<f32>(q.x, 1.-q.y, q.z+frame.bias.y);
    return s;
}

@fragment fn fs(s:Surface) -> @location(0) vec4<f32> {
    var strength=1.;
    // SHADOW_SAMPLE
    var rgb = s.diffuse.rgb + strength*s.key.rgb;
    let z = s.diffuse.w;
    if (frame.fog.w > 0.) {
        let d = z*frame.fog.w;
        rgb = mix(rgb,frame.fog.rgb,1.-exp(-d*d));
    } else if (frame.fog.w < 0.) {
        rgb = mix(rgb,frame.fog.rgb,smoothstep(frame.display.x,frame.display.y,z));
    }
    if (frame.display.w==4.) {
        rgb = rtACES(rgb,frame.display.z);
    } else if (frame.display.w==2.) {
        let scaled=rgb*frame.display.z;
        rgb = scaled/(vec3<f32>(1.)+scaled);
    } else if (frame.display.w==1.) {
        rgb = rgb*frame.display.z;
    }
    return vec4<f32>(rtSRGB(max(rgb,vec3<f32>(0.))),1.);
}
