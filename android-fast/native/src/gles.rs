//! Pure native OpenGL ES 3.2 + EGL forward renderer tuned for Qualcomm Adreno 610.
//! - Zero external GPU crate dependencies (compiles in <1s)
//! - mediump FP16 shaders (2x ALU throughput on Adreno 610)
//! - Hardware-scaled ANativeWindow buffer (540p/480p/360p -> free HWC upscale to 1080p)
//! - 6-plane frustum culling + state-sorted opaque front-to-back & transparent back-to-front
//! - glInvalidateFramebuffer(DEPTH) before eglSwapBuffers (zero Adreno GMEM depth writeback)
//! - Single-pass 2D HUD quad composited directly (zero WebView SurfaceFlinger layer)

use std::collections::HashMap;
use std::ffi::{c_char, c_void};

use crate::ffi::*;
use crate::mesh_lod;

// ---------------------------------------------------------------------------
// Shaders (GLSL ES 3.00 — mediump FP16 fragments for Adreno 610)
// ---------------------------------------------------------------------------

const VS_STATIC: &str = r#"#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUv;
layout(location=3) in vec4 aColor;
layout(location=4) in vec4 aInst0;
layout(location=5) in vec4 aInst1;
layout(location=6) in vec4 aInst2;
layout(location=7) in vec4 aInst3;
layout(location=8) in vec4 aInstColor;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uUseInstancing;
uniform float uWindAmp;
uniform float uTime;
uniform vec4 uUvTransform; // offsetX, offsetY, repeatX, repeatY

out mediump vec3 vNormal;
out mediump vec2 vUv;
out mediump vec4 vColor;
out highp vec3 vWorldPos;

void main() {
    mat4 m = uUseInstancing > 0.5 ? (uModel * mat4(aInst0, aInst1, aInst2, aInst3)) : uModel;
    vec3 p = aPos;
    if (uWindAmp > 0.0001) {
        float h = max(p.y, 0.0);
        p.x += sin(uTime * 2.3 + m[3].x * 0.7 + m[3].z * 0.5) * uWindAmp * h;
    }
    vec4 wp = m * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(m) * aNorm);
    vUv = aUv * uUvTransform.zw + uUvTransform.xy;
    vColor = uUseInstancing > 0.5 ? (aColor * aInstColor) : aColor;
    gl_Position = uViewProj * wp;
}
"#;

const VS_SKINNED: &str = r#"#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUv;
layout(location=3) in vec4 aColor;
layout(location=4) in vec4 aSkinIdx;
layout(location=5) in vec4 aSkinWt;

layout(std140) uniform BoneBlock {
    vec4 uBones[384]; // 128 bones * 3 rows (3x4 affine matrices)
};

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform vec4 uUvTransform;

out mediump vec3 vNormal;
out mediump vec2 vUv;
out mediump vec4 vColor;
out highp vec3 vWorldPos;

vec3 skinPos(int idx, vec3 p) {
    int b = clamp(idx, 0, 127) * 3;
    return vec3(
        dot(uBones[b].xyz, p) + uBones[b].w,
        dot(uBones[b + 1].xyz, p) + uBones[b + 1].w,
        dot(uBones[b + 2].xyz, p) + uBones[b + 2].w
    );
}

vec3 skinNorm(int idx, vec3 n) {
    int b = clamp(idx, 0, 127) * 3;
    return vec3(
        dot(uBones[b].xyz, n),
        dot(uBones[b + 1].xyz, n),
        dot(uBones[b + 2].xyz, n)
    );
}

void main() {
    vec4 w = aSkinWt;
    vec3 sp = skinPos(int(aSkinIdx.x), aPos) * w.x
            + skinPos(int(aSkinIdx.y), aPos) * w.y
            + skinPos(int(aSkinIdx.z), aPos) * w.z
            + skinPos(int(aSkinIdx.w), aPos) * w.w;
    vec3 sn = skinNorm(int(aSkinIdx.x), aNorm) * w.x
            + skinNorm(int(aSkinIdx.y), aNorm) * w.y
            + skinNorm(int(aSkinIdx.z), aNorm) * w.z
            + skinNorm(int(aSkinIdx.w), aNorm) * w.w;
    vec4 wp = uModel * vec4(sp, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(uModel) * sn);
    vUv = aUv * uUvTransform.zw + uUvTransform.xy;
    vColor = aColor;
    gl_Position = uViewProj * wp;
}
"#;

const FS_FORWARD: &str = r#"#version 300 es
precision mediump float;

in mediump vec3 vNormal;
in mediump vec2 vUv;
in mediump vec4 vColor;
in highp vec3 vWorldPos;

uniform sampler2D uMap;
uniform vec4 uColor;       // rgb (linear) + opacity
uniform vec4 uEmissive;    // rgb (linear) + intensity
uniform vec4 uMatParams;   // x: hasMap, y: alphaTest, z: unlit, w: vertexColors
uniform vec4 uMatExtra;    // x: roughness, y: metalness, z: glaze/clearcoat, w: unused
uniform vec3 uDirLightDir;
uniform vec3 uDirLightColor;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform highp vec3 uCamPos;
uniform vec3 uFogColor;
uniform vec4 uFogParams;   // x: near, y: far, z: density, w: mode (0=none,1=linear,2=exp2)

out vec4 fragColor;

vec3 srgbToLinear(vec3 c) {
    return c * c;
}

vec3 linearToSrgb(vec3 c) {
    return sqrt(max(c, vec3(0.0)));
}

vec3 acesFilm(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

// Fast pow-free specular lobe on Adreno 610 FP16 (zero SFU pow() stalls!)
float fastPow(float x, float p) {
    return x / (p - p * x + x + 0.0001);
}

void main() {
    vec4 base = uColor;
    base.rgb *= vColor.rgb;
    base.a *= vColor.a;
    if (uMatParams.x > 0.5) {
        vec4 tex = texture(uMap, vUv);
        base.rgb *= srgbToLinear(tex.rgb);
        base.a *= tex.a;
    }
    if (uMatParams.y > 0.001 && base.a < uMatParams.y) {
        discard;
    }

    vec3 rgb;
    if (uMatParams.z > 0.5) {
        rgb = base.rgb + uEmissive.rgb * uEmissive.w;
    } else {
        vec3 N = normalize(vNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 L = uDirLightDir;

        float ndl = dot(N, L);
        float ndlPos = max(ndl, 0.0);
        float wrap = clamp(ndl * 0.62 + 0.38, 0.0, 1.0);
        float hemiT = N.y * 0.5 + 0.5;
        vec3 ambient = mix(uHemiGround, uHemiSky, hemiT);

        // Fast-path for high-overdraw translucent shells (e.g. ENT skin/fascia layers):
        // skips Fresnel/IBL/specular ALU to cut Adreno 610 translucent fill cost in half!
        if (base.a < 0.95) {
            rgb = base.rgb * (ambient * 0.95 + uDirLightColor * wrap * 1.05) + uEmissive.rgb * uEmissive.w;
        } else {
            vec3 V = normalize(vec3(uCamPos - vWorldPos));
            vec3 H = normalize(L + V);

            float rough = clamp(uMatExtra.x, 0.06, 0.98);
            float metal = clamp(uMatExtra.y, 0.0, 1.0);
            float glaze = clamp(uMatExtra.z, 0.0, 1.0);
            float smoothF = 1.0 - rough;
            float smooth2 = smoothF * smoothF;

            float ndv = max(dot(N, V), 0.001);
            float ndh = max(dot(N, H), 0.0);

            // Schlick Fresnel (pow-free)
            vec3 F0 = mix(vec3(0.04), base.rgb, metal);
            float f1 = 1.0 - ndv;
            float f2 = f1 * f1;
            vec3 F = F0 + (vec3(1.0) - F0) * (f2 * f2 * f1);

            float ry = clamp((2.0 * ndv * N.y - V.y) * 0.5 + 0.5, 0.0, 1.0);
            vec3 envRefl = mix(uHemiGround * 0.85, uHemiSky * 1.35 + vec3(0.10), ry);

            float specPow = mix(6.0, 96.0, smooth2);
            float spec = fastPow(ndh, specPow) * (specPow * 0.032 + 0.25) * ndlPos;
            float coat = glaze > 0.01 ? (fastPow(ndh, 72.0) * 1.45 * ndlPos * glaze) : 0.0;

            vec3 kd = (vec3(1.0) - F) * (1.0 - metal);
            vec3 diff = kd * base.rgb * (ambient * 0.92 + uDirLightColor * wrap * 1.05);
            vec3 directSpec = F * uDirLightColor * spec + vec3(coat) * uDirLightColor;
            vec3 iblSpec = F * envRefl * (0.22 + 0.78 * smooth2) * (1.0 + glaze * 0.5);

            rgb = diff + directSpec + iblSpec + uEmissive.rgb * uEmissive.w;
        }
    }

    if (uFogParams.w > 0.5) {
        highp float dist = length(uCamPos - vWorldPos);
        float fogF = 0.0;
        if (uFogParams.w < 1.5) {
            fogF = clamp((dist - uFogParams.x) / max(uFogParams.y - uFogParams.x, 0.001), 0.0, 1.0);
        } else {
            float d = dist * uFogParams.z;
            fogF = 1.0 - exp(-d * d);
        }
        rgb = mix(rgb, uFogColor, clamp(fogF, 0.0, 1.0));
    }

    // ACES Filmic tone mapping + linear -> sRGB output (matches Three.js r187 output!)
    rgb = linearToSrgb(acesFilm(rgb * 1.05));
    fragColor = vec4(rgb, base.a);
}
"#;

const VS_POINTS: &str = r#"#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=3) in vec4 aColor;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uPointSize;
uniform float uScaleH;

out mediump vec4 vColor;

void main() {
    vec4 wp = uModel * vec4(aPos, 1.0);
    vec4 cp = uViewProj * wp;
    gl_Position = cp;
    float dist = max(cp.w, 0.1);
    gl_PointSize = clamp(uPointSize * uScaleH / dist, 1.5, 14.0);
    vColor = aColor;
}
"#;

const FS_POINTS: &str = r#"#version 300 es
precision mediump float;
in mediump vec4 vColor;
uniform sampler2D uMap;
uniform vec4 uColor;
uniform float uHasMap;
out vec4 fragColor;

void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    vec4 col = uColor * vColor;
    if (uHasMap > 0.5) {
        col *= texture(uMap, gl_PointCoord);
    } else {
        col.a *= smoothstep(1.0, 0.15, r2);
    }
    if (col.a < 0.02) discard;
    fragColor = col;
}
"#;

const VS_LINES: &str = r#"#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=3) in vec4 aColor;
uniform mat4 uViewProj;
uniform mat4 uModel;
out mediump vec4 vColor;
void main() {
    gl_Position = uViewProj * (uModel * vec4(aPos, 1.0));
    vColor = aColor;
}
"#;

const FS_LINES: &str = r#"#version 300 es
precision mediump float;
in mediump vec4 vColor;
uniform vec4 uColor;
out vec4 fragColor;
void main() {
    fragColor = uColor * vColor;
}
"#;

const VS_HUD: &str = r#"#version 300 es
precision mediump float;
out vec2 vUv;
void main() {
    vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    vUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
    gl_Position = vec4(pos, 0.0, 1.0);
}
"#;

const FS_HUD: &str = r#"#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uHudTex;
out vec4 fragColor;
void main() {
    vec4 c = texture(uHudTex, vUv);
    if (c.a < 0.01) discard;
    fragColor = c;
}
"#;

// ---------------------------------------------------------------------------
// Data Structures
// ---------------------------------------------------------------------------

struct ForwardLocs {
    prog: GLuint,
    u_view_proj: GLint,
    u_model: GLint,
    u_use_instancing: GLint,
    u_wind_amp: GLint,
    u_time: GLint,
    u_uv_transform: GLint,
    u_map: GLint,
    u_color: GLint,
    u_emissive: GLint,
    u_mat_params: GLint,
    u_mat_extra: GLint,
    u_dir_dir: GLint,
    u_dir_col: GLint,
    u_hemi_sky: GLint,
    u_hemi_gnd: GLint,
    u_cam_pos: GLint,
    u_fog_col: GLint,
    u_fog_params: GLint,
}

struct PointsLocs {
    prog: GLuint,
    u_view_proj: GLint,
    u_model: GLint,
    u_point_size: GLint,
    u_scale_h: GLint,
    u_map: GLint,
    u_color: GLint,
    u_has_map: GLint,
}

struct LinesLocs {
    prog: GLuint,
    u_view_proj: GLint,
    u_model: GLint,
    u_color: GLint,
}

struct HudLocs {
    prog: GLuint,
    u_hud_tex: GLint,
}

pub struct GpuGeometry {
    pub vao: GLuint,
    pub vbo: GLuint,
    pub ibo: GLuint,
    pub index_count: i32,
    pub vertex_count: i32,
    pub skinned: bool,
    pub mode: GLenum,
    pub sphere: [f32; 4],
    pub orig_tris: usize,
    pub final_tris: usize,
    pub cpu_verts: Vec<f32>,
    pub cpu_indices: Vec<u32>,
}

struct StaticBatch {
    vao: GLuint,
    vbo: GLuint,
    ibo: GLuint,
    index_count: i32,
    tri_count: u32,
    mat: GpuMaterial,
    is_transparent: bool,
}

#[derive(Clone, Copy)]
pub struct GpuMaterial {
    pub color: [f32; 4],
    pub emissive: [f32; 4], // rgb + intensity
    pub tex_id: u32,
    pub alpha_test: f32,
    pub unlit: bool,
    pub vertex_colors: bool,
    pub transparent: bool,
    pub blending: u8,       // 0=normal, 1=additive, 2=multiply
    pub side: u8,           // 0=front, 1=back, 2=double
    pub depth_write: bool,
    pub depth_test: bool,
    pub roughness: f32,
    pub metalness: f32,
    pub glaze: f32,
    pub uv_transform: [f32; 4],
    pub point_size: f32,
    pub wind_amp: f32,
    pub polygon_offset: f32,
}

impl Default for GpuMaterial {
    fn default() -> Self {
        Self {
            color: [1.0, 1.0, 1.0, 1.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
            tex_id: 0,
            alpha_test: 0.0,
            unlit: false,
            vertex_colors: false,
            transparent: false,
            blending: 0,
            side: 0,
            depth_write: true,
            depth_test: true,
            roughness: 0.65,
            metalness: 0.0,
            glaze: 0.0,
            uv_transform: [0.0, 0.0, 1.0, 1.0],
            point_size: 8.0,
            wind_amp: 0.0,
            polygon_offset: 0.0,
        }
    }
}

pub struct FrameLighting {
    pub clear_color: [f32; 4],
    pub dir_dir: [f32; 3],
    pub dir_color: [f32; 3],
    pub hemi_sky: [f32; 3],
    pub hemi_ground: [f32; 3],
    pub cam_pos: [f32; 3],
    pub fog_color: [f32; 3],
    pub fog_params: [f32; 4],
    pub time_sec: f32,
    pub bg_tex_id: u32,
}

#[derive(Clone, Copy)]
pub struct DrawItem {
    pub geom_id: u32,
    pub mat_id: u32,
    pub kind: u8, // 0=mesh, 1=instanced, 2=skinned, 3=points, 4=lines, 5=line_strip
    pub instance_count: u32,
    pub instance_offset: usize, // offset in floats into inst_data (20 floats per instance: 16 mat4 + 4 color)
    pub bone_count: u32,
    pub bone_offset: usize, // offset in floats into bone_data (16 floats per bone mat4)
    pub world: [f32; 16],
    pub dist_sq: f32,
    pub no_cull: bool,
}

#[allow(dead_code)]
pub struct FrameStats {
    pub draws: u32,
    pub culled: u32,
    pub triangles: u32,
    pub render_w: i32,
    pub render_h: i32,
    pub cpu_gl_ms: f32,
}

pub struct GlesRenderer {
    dpy: EGLDisplay,
    _cfg: EGLConfig,
    ctx: EGLContext,
    surf: EGLSurface,
    window: *mut ANativeWindow,

    pub phys_w: i32,
    pub phys_h: i32,
    pub render_w: i32,
    pub render_h: i32,
    pub res_tier: usize, // 0=540p, 1=480p, 2=432p, 3=360p
    pub min_res_tier: usize, // Never upscale above this tier (keeps 60fps locked!)

    prog_static: ForwardLocs,
    prog_skinned: ForwardLocs,
    prog_points: PointsLocs,
    prog_lines: LinesLocs,
    prog_hud: HudLocs,

    empty_vao: GLuint,
    inst_vbo: GLuint,
    inst_cap_bytes: usize,
    bone_ubo: GLuint,
    white_tex: GLuint,

    hud_tex: GLuint,
    hud_w: i32,
    hud_h: i32,
    hud_valid: bool,

    pub geometries: HashMap<u32, GpuGeometry>,
    pub textures: HashMap<u32, GLuint>,
    pub materials: HashMap<u32, GpuMaterial>,

    // Reusable scratch buffers (zero per-frame heap alloc!)
    opaque_list: Vec<(u64, usize)>,
    trans_list: Vec<(u32, usize)>,
    bone_3x4_scratch: Vec<f32>,

    // Auto static material batching for high-draw scenes (e.g. ENT 800-mesh anatomy -> ~8 draws!)
    static_batches: Vec<StaticBatch>,
    static_batch_hash: u64,
    pub static_batch_rebuilds: u32,

    pub total_orig_tris: usize,
    pub total_final_tris: usize,
}

impl GlesRenderer {
    pub unsafe fn new(window: *mut ANativeWindow, phys_w: i32, phys_h: i32, initial_tier: usize) -> Result<Self, String> {
        let dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        if dpy == EGL_NO_DISPLAY {
            return Err("eglGetDisplay failed".into());
        }
        let (mut maj, mut min) = (0, 0);
        if eglInitialize(dpy, &mut maj, &mut min) == 0 {
            return Err(format!("eglInitialize failed: 0x{:x}", eglGetError()));
        }

        let cfg_attribs = [
            EGL_SURFACE_TYPE, EGL_WINDOW_BIT,
            EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
            EGL_RED_SIZE, 8,
            EGL_GREEN_SIZE, 8,
            EGL_BLUE_SIZE, 8,
            EGL_ALPHA_SIZE, 8,
            EGL_DEPTH_SIZE, 24,
            EGL_NONE,
        ];
        let mut cfg: EGLConfig = std::ptr::null_mut();
        let mut num_cfg: EGLint = 0;
        if eglChooseConfig(dpy, cfg_attribs.as_ptr(), &mut cfg, 1, &mut num_cfg) == 0 || num_cfg == 0 {
            let cfg_attribs16 = [
                EGL_SURFACE_TYPE, EGL_WINDOW_BIT,
                EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
                EGL_RED_SIZE, 8,
                EGL_GREEN_SIZE, 8,
                EGL_BLUE_SIZE, 8,
                EGL_DEPTH_SIZE, 16,
                EGL_NONE,
            ];
            if eglChooseConfig(dpy, cfg_attribs16.as_ptr(), &mut cfg, 1, &mut num_cfg) == 0 || num_cfg == 0 {
                return Err(format!("eglChooseConfig failed: 0x{:x}", eglGetError()));
            }
        }

        let tier = initial_tier.min(5);
        let (rw, rh) = compute_scaled_size(phys_w, phys_h, tier);
        ANativeWindow_setBuffersGeometry(window, rw, rh, 0);

        let surf = eglCreateWindowSurface(dpy, cfg, window, std::ptr::null());
        if surf == EGL_NO_SURFACE {
            return Err(format!("eglCreateWindowSurface failed: 0x{:x}", eglGetError()));
        }

        // Try no-error context first for lowest Adreno CPU driver overhead
        let ctx_no_err = [
            EGL_CONTEXT_CLIENT_VERSION, 3,
            EGL_CONTEXT_OPENGL_NO_ERROR_KHR, 1,
            EGL_NONE,
        ];
        let mut ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctx_no_err.as_ptr());
        if ctx == EGL_NO_CONTEXT {
            let ctx_std = [EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE];
            ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctx_std.as_ptr());
        }
        if ctx == EGL_NO_CONTEXT {
            return Err(format!("eglCreateContext failed: 0x{:x}", eglGetError()));
        }

        if eglMakeCurrent(dpy, surf, surf, ctx) == 0 {
            return Err(format!("eglMakeCurrent failed: 0x{:x}", eglGetError()));
        }
        eglSwapInterval(dpy, 1);

        let prog_static = build_forward_locs(compile_program(VS_STATIC, FS_FORWARD)?);
        let prog_skinned = build_forward_locs(compile_program(VS_SKINNED, FS_FORWARD)?);
        let block_idx = glGetUniformBlockIndex(prog_skinned.prog, b"BoneBlock\0".as_ptr() as *const c_char);
        if block_idx != GL_INVALID_INDEX {
            glUniformBlockBinding(prog_skinned.prog, block_idx, 0);
        }

        let p_pts = compile_program(VS_POINTS, FS_POINTS)?;
        let prog_points = PointsLocs {
            prog: p_pts,
            u_view_proj: uloc(p_pts, b"uViewProj\0"),
            u_model: uloc(p_pts, b"uModel\0"),
            u_point_size: uloc(p_pts, b"uPointSize\0"),
            u_scale_h: uloc(p_pts, b"uScaleH\0"),
            u_map: uloc(p_pts, b"uMap\0"),
            u_color: uloc(p_pts, b"uColor\0"),
            u_has_map: uloc(p_pts, b"uHasMap\0"),
        };

        let p_lin = compile_program(VS_LINES, FS_LINES)?;
        let prog_lines = LinesLocs {
            prog: p_lin,
            u_view_proj: uloc(p_lin, b"uViewProj\0"),
            u_model: uloc(p_lin, b"uModel\0"),
            u_color: uloc(p_lin, b"uColor\0"),
        };

        let p_hud = compile_program(VS_HUD, FS_HUD)?;
        let prog_hud = HudLocs {
            prog: p_hud,
            u_hud_tex: uloc(p_hud, b"uHudTex\0"),
        };

        let mut empty_vao = 0;
        glGenVertexArrays(1, &mut empty_vao);

        let mut inst_vbo = 0;
        glGenBuffers(1, &mut inst_vbo);
        let inst_cap_bytes = 64 * 1024;
        glBindBuffer(GL_ARRAY_BUFFER, inst_vbo);
        glBufferData(GL_ARRAY_BUFFER, inst_cap_bytes as GLsizeiptr, std::ptr::null(), GL_STREAM_DRAW);

        let mut bone_ubo = 0;
        glGenBuffers(1, &mut bone_ubo);
        glBindBuffer(GL_UNIFORM_BUFFER, bone_ubo);
        glBufferData(GL_UNIFORM_BUFFER, (384 * 16) as GLsizeiptr, std::ptr::null(), GL_STREAM_DRAW);
        glBindBufferBase(GL_UNIFORM_BUFFER, 0, bone_ubo);

        let mut white_tex = 0;
        glGenTextures(1, &mut white_tex);
        glBindTexture(GL_TEXTURE_2D, white_tex);
        let white_px: [u8; 4] = [255, 255, 255, 255];
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8 as GLint, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, white_px.as_ptr() as *const c_void);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);

        let mut hud_tex = 0;
        glGenTextures(1, &mut hud_tex);
        glBindTexture(GL_TEXTURE_2D, hud_tex);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glEnable(GL_DEPTH_TEST);
        glDepthFunc(GL_LEQUAL);
        glViewport(0, 0, rw, rh);

        log_info(&format!(
            "GLES3 ready: phys={}x{} render={}x{} (tier={})",
            phys_w, phys_h, rw, rh, tier
        ));

        Ok(Self {
            dpy,
            _cfg: cfg,
            ctx,
            surf,
            window,
            phys_w,
            phys_h,
            render_w: rw,
            render_h: rh,
            res_tier: tier,
            min_res_tier: tier,
            prog_static,
            prog_skinned,
            prog_points,
            prog_lines,
            prog_hud,
            empty_vao,
            inst_vbo,
            inst_cap_bytes,
            bone_ubo,
            white_tex,
            hud_tex,
            hud_w: 0,
            hud_h: 0,
            hud_valid: false,
            geometries: HashMap::new(),
            textures: HashMap::new(),
            materials: HashMap::new(),
            opaque_list: Vec::with_capacity(512),
            trans_list: Vec::with_capacity(128),
            bone_3x4_scratch: vec![0.0; 384 * 4],
            static_batches: Vec::new(),
            static_batch_hash: 0,
            static_batch_rebuilds: 0,
            total_orig_tris: 0,
            total_final_tris: 0,
        })
    }

    pub unsafe fn set_resolution_tier(&mut self, tier: usize, set_min: bool) {
        let tier = tier.min(5);
        if set_min {
            self.min_res_tier = tier;
        }
        let target = tier.max(self.min_res_tier);
        if target == self.res_tier {
            return;
        }
        let (rw, rh) = compute_scaled_size(self.phys_w, self.phys_h, target);
        self.res_tier = target;
        self.render_w = rw;
        self.render_h = rh;
        ANativeWindow_setBuffersGeometry(self.window, rw, rh, 0);
        glViewport(0, 0, rw, rh);
        log_info(&format!("Resolution -> {}x{} (tier={} min={})", rw, rh, target, self.min_res_tier));
    }

    pub unsafe fn set_resolution_height(&mut self, target_h: i32) {
        let tier = match target_h {
            h if h >= 1000 => 0,
            h if h >= 840 => 1,
            h if h >= 680 => 2,
            h if h >= 510 => 3,
            h if h >= 440 => 4,
            _ => 5,
        };
        self.min_res_tier = tier;
        if tier == self.res_tier {
            return;
        }
        let (rw, rh) = compute_scaled_size(self.phys_w, self.phys_h, tier);
        self.res_tier = tier;
        self.render_w = rw;
        self.render_h = rh;
        ANativeWindow_setBuffersGeometry(self.window, rw, rh, 0);
        glViewport(0, 0, rw, rh);
        log_info(&format!("Resolution -> {}x{} (h={} tier={})", rw, rh, target_h, tier));
    }

    pub unsafe fn resize(&mut self, phys_w: i32, phys_h: i32) {
        if phys_w <= 0 || phys_h <= 0 {
            return;
        }
        self.phys_w = phys_w;
        self.phys_h = phys_h;
        let (rw, rh) = compute_scaled_size(phys_w, phys_h, self.res_tier);
        self.render_w = rw;
        self.render_h = rh;
        ANativeWindow_setBuffersGeometry(self.window, rw, rh, 0);
        glViewport(0, 0, rw, rh);
    }

    unsafe fn clear_static_batches(&mut self) {
        for b in self.static_batches.drain(..) {
            glDeleteVertexArrays(1, &b.vao);
            glDeleteBuffers(1, &b.vbo);
            if b.ibo != 0 {
                glDeleteBuffers(1, &b.ibo);
            }
        }
        self.static_batch_hash = 0;
    }

    pub unsafe fn clear_scene_resources(&mut self) {
        self.clear_static_batches();
        for (_, g) in self.geometries.drain() {
            glDeleteVertexArrays(1, &g.vao);
            glDeleteBuffers(1, &g.vbo);
            if g.ibo != 0 {
                glDeleteBuffers(1, &g.ibo);
            }
        }
        for (_, t) in self.textures.drain() {
            glDeleteTextures(1, &t);
        }
        self.materials.clear();
        self.total_orig_tris = 0;
        self.total_final_tris = 0;
    }

    #[allow(clippy::too_many_arguments)]
    pub unsafe fn upload_geometry(
        &mut self,
        id: u32,
        pos: &[f32],
        norm: Option<&[f32]>,
        uv: Option<&[f32]>,
        col: Option<&[f32]>,
        col_item_size: usize,
        skin_idx: Option<&[f32]>,
        skin_wt: Option<&[f32]>,
        indices: Option<&[u32]>,
        mode_code: u8, // 0=triangles, 1=points, 2=lines, 3=line_strip
        target_tris: usize,
    ) {
        if let Some(old) = self.geometries.remove(&id) {
            self.total_orig_tris = self.total_orig_tris.saturating_sub(old.orig_tris);
            self.total_final_tris = self.total_final_tris.saturating_sub(old.final_tris);
            glDeleteVertexArrays(1, &old.vao);
            glDeleteBuffers(1, &old.vbo);
            if old.ibo != 0 {
                glDeleteBuffers(1, &old.ibo);
            }
        }

        let is_tris = mode_code == 0;
        let mesh = mesh_lod::build_mesh(
            pos, norm, uv, col, col_item_size, skin_idx, skin_wt, indices, is_tris, target_tris,
        );
        if mesh.vertices.is_empty() {
            return;
        }

        let mut vao = 0;
        let mut vbo = 0;
        let mut ibo = 0;
        glGenVertexArrays(1, &mut vao);
        glGenBuffers(1, &mut vbo);
        glBindVertexArray(vao);

        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glBufferData(
            GL_ARRAY_BUFFER,
            (mesh.vertices.len() * 4) as GLsizeiptr,
            mesh.vertices.as_ptr() as *const c_void,
            GL_STATIC_DRAW,
        );

        let stride_bytes = (mesh.stride_floats * 4) as GLsizei;
        // loc 0: pos (3f)
        glEnableVertexAttribArray(0);
        glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, stride_bytes, 0 as *const c_void);
        // loc 1: norm (3f)
        glEnableVertexAttribArray(1);
        glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, stride_bytes, (3 * 4) as *const c_void);
        // loc 2: uv (2f)
        glEnableVertexAttribArray(2);
        glVertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, stride_bytes, (6 * 4) as *const c_void);
        // loc 3: color (4f)
        glEnableVertexAttribArray(3);
        glVertexAttribPointer(3, 4, GL_FLOAT, GL_FALSE, stride_bytes, (8 * 4) as *const c_void);

        if mesh.skinned {
            // loc 4: skinIdx (4f), loc 5: skinWt (4f)
            glEnableVertexAttribArray(4);
            glVertexAttribPointer(4, 4, GL_FLOAT, GL_FALSE, stride_bytes, (12 * 4) as *const c_void);
            glEnableVertexAttribArray(5);
            glVertexAttribPointer(5, 4, GL_FLOAT, GL_FALSE, stride_bytes, (16 * 4) as *const c_void);
        } else {
            // Bind shared instance VBO to locs 4..8 (divisor = 1)
            glBindBuffer(GL_ARRAY_BUFFER, self.inst_vbo);
            let inst_stride = (20 * 4) as GLsizei;
            for k in 0..4u32 {
                glEnableVertexAttribArray(4 + k);
                glVertexAttribPointer(4 + k, 4, GL_FLOAT, GL_FALSE, inst_stride, ((k * 16) as usize) as *const c_void);
                glVertexAttribDivisor(4 + k, 1);
            }
            glEnableVertexAttribArray(8);
            glVertexAttribPointer(8, 4, GL_FLOAT, GL_FALSE, inst_stride, (64usize) as *const c_void);
            glVertexAttribDivisor(8, 1);
        }

        let index_count = if !mesh.indices.is_empty() && is_tris {
            glGenBuffers(1, &mut ibo);
            glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ibo);
            glBufferData(
                GL_ELEMENT_ARRAY_BUFFER,
                (mesh.indices.len() * 4) as GLsizeiptr,
                mesh.indices.as_ptr() as *const c_void,
                GL_STATIC_DRAW,
            );
            mesh.indices.len() as i32
        } else {
            0
        };

        glBindVertexArray(0);

        let vertex_count = (mesh.vertices.len() / mesh.stride_floats) as i32;
        let mode = match mode_code {
            1 => GL_POINTS,
            2 => GL_LINES,
            3 => GL_LINE_STRIP,
            _ => GL_TRIANGLES,
        };

        self.total_orig_tris += mesh.orig_tris;
        self.total_final_tris += mesh.final_tris;

        let keep_cpu = !mesh.skinned && is_tris && mesh.stride_floats == 12 && mesh.final_tris <= 1500;
        let (cpu_verts, cpu_indices) = if keep_cpu {
            (mesh.vertices, mesh.indices)
        } else {
            (Vec::new(), Vec::new())
        };

        self.geometries.insert(
            id,
            GpuGeometry {
                vao,
                vbo,
                ibo,
                index_count,
                vertex_count,
                skinned: mesh.skinned,
                mode,
                sphere: mesh.sphere,
                orig_tris: mesh.orig_tris,
                final_tris: mesh.final_tris,
                cpu_verts,
                cpu_indices,
            },
        );
    }

    pub unsafe fn upload_texture(&mut self, id: u32, w: i32, h: i32, rgba: &[u8], repeat_s: bool, repeat_t: bool) {
        if w <= 0 || h <= 0 || rgba.len() < (w * h * 4) as usize {
            return;
        }
        let tex = match self.textures.get(&id) {
            Some(&t) => t,
            None => {
                let mut t = 0;
                glGenTextures(1, &mut t);
                self.textures.insert(id, t);
                t
            }
        };
        glBindTexture(GL_TEXTURE_2D, tex);
        glTexImage2D(
            GL_TEXTURE_2D,
            0,
            GL_RGBA8 as GLint,
            w,
            h,
            0,
            GL_RGBA,
            GL_UNSIGNED_BYTE,
            rgba.as_ptr() as *const c_void,
        );
        glGenerateMipmap(GL_TEXTURE_2D);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, if repeat_s { GL_REPEAT } else { GL_CLAMP_TO_EDGE });
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, if repeat_t { GL_REPEAT } else { GL_CLAMP_TO_EDGE });
    }

    pub unsafe fn upload_hud_bitmap(&mut self, w: i32, h: i32, rgba: &[u8]) {
        if w <= 0 || h <= 0 || rgba.len() < (w * h * 4) as usize {
            return;
        }
        glBindTexture(GL_TEXTURE_2D, self.hud_tex);
        if w == self.hud_w && h == self.hud_h {
            glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, rgba.as_ptr() as *const c_void);
        } else {
            glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8 as GLint, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba.as_ptr() as *const c_void);
            self.hud_w = w;
            self.hud_h = h;
        }
        self.hud_valid = true;
    }

    pub fn upsert_material(&mut self, id: u32, mat: GpuMaterial) {
        self.materials.insert(id, mat);
    }

    unsafe fn rebuild_static_batches(&mut self, draws: &[DrawItem], new_hash: u64) {
        self.clear_static_batches();
        self.static_batch_hash = new_hash;
        self.static_batch_rebuilds = self.static_batch_rebuilds.wrapping_add(1);

        type BatchKey = (u32, bool, u8, u8, bool, bool, bool, i32, i32, i32, i32);
        let mut buckets: HashMap<BatchKey, (GpuMaterial, bool, Vec<f32>, Vec<u32>)> = HashMap::new();

        for d in draws {
            if d.kind != 0 {
                continue;
            }
            let Some(g) = self.geometries.get(&d.geom_id) else { continue };
            if g.skinned || g.cpu_verts.is_empty() {
                continue;
            }
            let mat = self.materials.get(&d.mat_id).copied().unwrap_or_default();
            if mat.wind_amp.abs() > 0.0001 {
                continue;
            }
            let is_trans = mat.transparent || mat.blending != 0;
            let want_dw = if is_trans && (mat.blending != 0 || !mat.depth_write) { false } else { mat.depth_write };
            // Backface-cull nested translucent anatomy shells to halve Adreno 610 transparent overdraw
            let batch_side = if is_trans { 0 } else { mat.side };
            let em_i = mat.emissive[3];
            let key: BatchKey = (
                mat.tex_id,
                is_trans,
                mat.blending,
                batch_side,
                mat.unlit,
                want_dw,
                mat.depth_test,
                (mat.alpha_test * 100.0) as i32,
                (mat.emissive[0] * em_i * 16.0) as i32,
                (mat.emissive[1] * em_i * 16.0) as i32,
                (mat.emissive[2] * em_i * 16.0) as i32,
            );
            let entry = buckets.entry(key).or_insert_with(|| {
                let mut bm = mat;
                bm.color = [1.0, 1.0, 1.0, 1.0];
                bm.uv_transform = [0.0, 0.0, 1.0, 1.0];
                bm.vertex_colors = true;
                bm.side = batch_side;
                bm.depth_write = want_dw;
                bm.roughness = bm.roughness.max(0.55);
                bm.glaze = 0.0;
                (bm, is_trans, Vec::with_capacity(4096), Vec::with_capacity(2048))
            });

            let verts = &mut entry.2;
            let inds = &mut entry.3;
            let base_v = (verts.len() / 12) as u32;
            let m = &d.world;
            let det3 = m[0] * (m[5] * m[10] - m[6] * m[9])
                - m[4] * (m[1] * m[10] - m[2] * m[9])
                + m[8] * (m[1] * m[6] - m[2] * m[5]);
            let flip_winding = det3 < 0.0;
            let uv_t = mat.uv_transform;
            let mc = mat.color;
            let use_vc = mat.vertex_colors;

            let n_verts = g.cpu_verts.len() / 12;
            verts.reserve(n_verts * 12);
            for vi in 0..n_verts {
                let s = vi * 12;
                let px = g.cpu_verts[s];
                let py = g.cpu_verts[s + 1];
                let pz = g.cpu_verts[s + 2];
                let wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
                let wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
                let wz = m[2] * px + m[6] * py + m[10] * pz + m[14];

                let nx = g.cpu_verts[s + 3];
                let ny = g.cpu_verts[s + 4];
                let nz = g.cpu_verts[s + 5];
                let mut wnx = m[0] * nx + m[4] * ny + m[8] * nz;
                let mut wny = m[1] * nx + m[5] * ny + m[9] * nz;
                let mut wnz = m[2] * nx + m[6] * ny + m[10] * nz;
                let nl = (wnx * wnx + wny * wny + wnz * wnz).sqrt();
                if nl > 1e-6 {
                    wnx /= nl;
                    wny /= nl;
                    wnz /= nl;
                } else {
                    wnx = 0.0;
                    wny = 1.0;
                    wnz = 0.0;
                }

                let u = g.cpu_verts[s + 6] * uv_t[2] + uv_t[0];
                let v = g.cpu_verts[s + 7] * uv_t[3] + uv_t[1];

                let (cr, cg, cb, ca) = if use_vc {
                    (
                        g.cpu_verts[s + 8] * mc[0],
                        g.cpu_verts[s + 9] * mc[1],
                        g.cpu_verts[s + 10] * mc[2],
                        g.cpu_verts[s + 11] * mc[3],
                    )
                } else {
                    (mc[0], mc[1], mc[2], mc[3])
                };

                verts.extend_from_slice(&[wx, wy, wz, wnx, wny, wnz, u, v, cr, cg, cb, ca]);
            }

            if !g.cpu_indices.is_empty() {
                inds.reserve(g.cpu_indices.len());
                if flip_winding {
                    for t in (0..(g.cpu_indices.len() / 3) * 3).step_by(3) {
                        inds.push(base_v + g.cpu_indices[t]);
                        inds.push(base_v + g.cpu_indices[t + 2]);
                        inds.push(base_v + g.cpu_indices[t + 1]);
                    }
                } else {
                    for &ix in &g.cpu_indices {
                        inds.push(base_v + ix);
                    }
                }
            } else {
                inds.reserve(n_verts);
                if flip_winding {
                    for t in (0..(n_verts / 3) * 3).step_by(3) {
                        inds.push(base_v + t as u32);
                        inds.push(base_v + (t + 2) as u32);
                        inds.push(base_v + (t + 1) as u32);
                    }
                } else {
                    for k in 0..n_verts as u32 {
                        inds.push(base_v + k);
                    }
                }
            }
        }

        for (_, (mat, is_transparent, verts, inds)) in buckets {
            if verts.is_empty() || inds.is_empty() {
                continue;
            }
            let mut vao = 0;
            let mut vbo = 0;
            let mut ibo = 0;
            glGenVertexArrays(1, &mut vao);
            glGenBuffers(1, &mut vbo);
            glGenBuffers(1, &mut ibo);
            glBindVertexArray(vao);

            glBindBuffer(GL_ARRAY_BUFFER, vbo);
            glBufferData(
                GL_ARRAY_BUFFER,
                (verts.len() * 4) as GLsizeiptr,
                verts.as_ptr() as *const c_void,
                GL_STATIC_DRAW,
            );
            let stride = (12 * 4) as GLsizei;
            glEnableVertexAttribArray(0);
            glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, stride, 0 as *const c_void);
            glEnableVertexAttribArray(1);
            glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, stride, (3 * 4) as *const c_void);
            glEnableVertexAttribArray(2);
            glVertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, stride, (6 * 4) as *const c_void);
            glEnableVertexAttribArray(3);
            glVertexAttribPointer(3, 4, GL_FLOAT, GL_FALSE, stride, (8 * 4) as *const c_void);

            glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ibo);
            glBufferData(
                GL_ELEMENT_ARRAY_BUFFER,
                (inds.len() * 4) as GLsizeiptr,
                inds.as_ptr() as *const c_void,
                GL_STATIC_DRAW,
            );
            glBindVertexArray(0);

            self.static_batches.push(StaticBatch {
                vao,
                vbo,
                ibo,
                index_count: inds.len() as i32,
                tri_count: (inds.len() / 3) as u32,
                mat,
                is_transparent,
            });
        }
        // Sort opaque batches before transparent batches
        self.static_batches.sort_by_key(|b| (b.is_transparent, b.mat.tex_id));
    }

    pub unsafe fn render_frame(
        &mut self,
        view_proj: &[f32; 16],
        lighting: &FrameLighting,
        draws: &[DrawItem],
        inst_data: &[f32],
        bone_data: &[f32],
        reuse_static_only: bool,
        pocket_ui: Option<(&mut crate::pocket_ui::PocketUi, crate::pocket_ui::PaintTextFn<'_>)>,
    ) -> FrameStats {
        let t_gl_start = std::time::Instant::now();
        glViewport(0, 0, self.render_w, self.render_h);
        glDisable(GL_SCISSOR_TEST);
        glEnable(GL_DEPTH_TEST);
        glDepthFunc(GL_LEQUAL);
        glDepthMask(GL_TRUE);
        glDisable(GL_BLEND);
        glDisable(GL_POLYGON_OFFSET_FILL);
        glClearColor(
            lighting.clear_color[0],
            lighting.clear_color[1],
            lighting.clear_color[2],
            lighting.clear_color[3],
        );
        glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);

        // Draw scene.background texture (e.g. Candy's Christmas market backdrop.png!) behind 3D geometry
        if lighting.bg_tex_id != 0 {
            if let Some(&bg_gl) = self.textures.get(&lighting.bg_tex_id) {
                glDisable(GL_DEPTH_TEST);
                glDepthMask(GL_FALSE);
                glDisable(GL_CULL_FACE);
                glDisable(GL_BLEND);
                glUseProgram(self.prog_hud.prog);
                glActiveTexture(GL_TEXTURE0);
                glBindTexture(GL_TEXTURE_2D, bg_gl);
                glUniform1i(self.prog_hud.u_hud_tex, 0);
                glBindVertexArray(self.empty_vao);
                glDrawArrays(GL_TRIANGLES, 0, 3);
                glEnable(GL_DEPTH_TEST);
                glDepthMask(GL_TRUE);
            }
        }

        // Upload packed instance buffer once per frame (orphaning avoids Adreno GPU sync stalls)
        if !inst_data.is_empty() {
            let bytes = inst_data.len() * 4;
            glBindBuffer(GL_ARRAY_BUFFER, self.inst_vbo);
            if bytes > self.inst_cap_bytes {
                self.inst_cap_bytes = (bytes * 3 / 2).max(65536);
                glBufferData(GL_ARRAY_BUFFER, self.inst_cap_bytes as GLsizeiptr, std::ptr::null(), GL_STREAM_DRAW);
            } else {
                glBufferData(GL_ARRAY_BUFFER, self.inst_cap_bytes as GLsizeiptr, std::ptr::null(), GL_STREAM_DRAW);
            }
            glBufferSubData(GL_ARRAY_BUFFER, 0, bytes as GLsizeiptr, inst_data.as_ptr() as *const c_void);
        }

        // Extract 6 frustum planes
        let planes = extract_frustum_planes(view_proj);

        self.opaque_list.clear();
        self.trans_list.clear();
        let mut culled = 0u32;

        // Auto static material batching for very high-draw static scenes without skeletal animation (e.g. ENT 811-part anatomy -> 4 draws!)
        let use_static_batch = draws.len() > 400 && bone_data.is_empty();
        if use_static_batch && !(reuse_static_only && !self.static_batches.is_empty()) {
            let mut h: u64 = 14695981039346656037u64;
            for d in draws {
                if d.kind != 0 {
                    continue;
                }
                let Some(g) = self.geometries.get(&d.geom_id) else { continue };
                if g.skinned || g.cpu_verts.is_empty() {
                    continue;
                }
                let mat = self.materials.get(&d.mat_id).copied().unwrap_or_default();
                if mat.wind_amp.abs() > 0.0001 {
                    continue;
                }
                let mix = |acc: &mut u64, v: u64| {
                    *acc ^= v;
                    *acc = acc.wrapping_mul(1099511628211u64);
                };
                mix(&mut h, d.geom_id as u64);
                mix(&mut h, d.mat_id as u64);
                mix(&mut h, mat.tex_id as u64);
                mix(&mut h, (mat.transparent as u64) | ((mat.side as u64) << 2) | ((mat.unlit as u64) << 4));
                mix(&mut h, mat.color[0].to_bits() as u64);
                mix(&mut h, mat.color[1].to_bits() as u64);
                mix(&mut h, mat.color[2].to_bits() as u64);
                mix(&mut h, mat.color[3].to_bits() as u64);
                mix(&mut h, mat.emissive[3].to_bits() as u64);
                mix(&mut h, d.world[12].to_bits() as u64);
                mix(&mut h, d.world[13].to_bits() as u64);
                mix(&mut h, d.world[14].to_bits() as u64);
                mix(&mut h, d.world[0].to_bits() as u64);
            }
            if h != self.static_batch_hash || self.static_batches.is_empty() {
                self.rebuild_static_batches(draws, h);
            }
        }

        if !(use_static_batch && reuse_static_only && !self.static_batches.is_empty()) {
            for (idx, d) in draws.iter().enumerate() {
                let Some(g) = self.geometries.get(&d.geom_id) else { continue };
                let mat = self.materials.get(&d.mat_id).copied().unwrap_or_default();
                if use_static_batch && d.kind == 0 && !g.skinned && !g.cpu_verts.is_empty() && mat.wind_amp.abs() <= 0.0001 {
                    continue;
                }
                // Frustum culling
                if !d.no_cull && d.kind != 1 {
                    if !sphere_in_frustum(&planes, &d.world, g.sphere) {
                        culled += 1;
                        continue;
                    }
                }
                if mat.transparent || mat.blending != 0 || d.kind == 3 {
                    // Sort back-to-front (larger dist_sq first -> invert bits)
                    let key = (!d.dist_sq.to_bits()).wrapping_add(1);
                    self.trans_list.push((key, idx));
                } else {
                    // Sort by (kind/program, mat_id, front-to-back depth) to maximize material state batching!
                    let prog_bits = (d.kind as u64 & 7) << 56;
                    let mat_bits = ((d.mat_id as u64) & 0xFFFF) << 40;
                    let depth_bits = (d.dist_sq.max(0.0).sqrt().min(4095.0) * 16.0) as u64;
                    self.opaque_list.push((prog_bits | mat_bits | depth_bits, idx));
                }
            }
        }

        self.opaque_list.sort_unstable_by_key(|x| x.0);
        self.trans_list.sort_unstable_by_key(|x| x.0);

        // Cached GL state to eliminate redundant driver calls
        let mut cur_prog: GLuint = 0;
        let mut cur_mat_id: u32 = u32::MAX;
        let mut cur_tex: GLuint = u32::MAX;
        let mut cur_cull: u8 = 255; // 0=front(cull back), 1=back(cull front), 2=double(disable)
        let mut cur_depth_write: bool = true;
        let mut cur_depth_test: bool = true;
        let mut cur_blend: u8 = 255; // 0=off, 1=alpha, 2=add, 3=mul
        let mut cur_poly_off: bool = false;
        let mut static_frame_bound = false;
        let mut skinned_frame_bound = false;

        let mut draw_count = 0u32;
        let mut tri_count = 0u32;

        // Draw opaque pass then transparent pass
        const IDENTITY_MAT4: [f32; 16] = [
            1.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            0.0, 0.0, 0.0, 1.0,
        ];
        for pass in 0..2 {
            // Render merged static batches for this pass first (collapses 800+ ENT draws into ~6!)
            if use_static_batch {
                let want_trans = pass == 1;
                for b in &self.static_batches {
                    if b.is_transparent != want_trans {
                        continue;
                    }
                    let mat = b.mat;
                    if mat.depth_test != cur_depth_test {
                        if mat.depth_test { glEnable(GL_DEPTH_TEST); } else { glDisable(GL_DEPTH_TEST); }
                        cur_depth_test = mat.depth_test;
                    }
                    if mat.depth_write != cur_depth_write {
                        glDepthMask(if mat.depth_write { GL_TRUE } else { GL_FALSE });
                        cur_depth_write = mat.depth_write;
                    }
                    if mat.side != cur_cull {
                        match mat.side {
                            0 => { glEnable(GL_CULL_FACE); glCullFace(GL_BACK); }
                            1 => { glEnable(GL_CULL_FACE); glCullFace(GL_FRONT); }
                            _ => { glDisable(GL_CULL_FACE); }
                        }
                        cur_cull = mat.side;
                    }
                    let want_blend = if pass == 0 { 0 } else {
                        match mat.blending { 1 => 2, 2 => 3, _ => 1 }
                    };
                    if want_blend != cur_blend {
                        match want_blend {
                            0 => glDisable(GL_BLEND),
                            1 => { glEnable(GL_BLEND); glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA); }
                            2 => { glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE); }
                            _ => { glEnable(GL_BLEND); glBlendFunc(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA); }
                        }
                        cur_blend = want_blend;
                    }
                    let tex_gl = if mat.tex_id != 0 {
                        self.textures.get(&mat.tex_id).copied().unwrap_or(self.white_tex)
                    } else {
                        self.white_tex
                    };
                    if tex_gl != cur_tex {
                        glActiveTexture(GL_TEXTURE0);
                        glBindTexture(GL_TEXTURE_2D, tex_gl);
                        cur_tex = tex_gl;
                    }
                    let locs = &self.prog_static;
                    if cur_prog != locs.prog {
                        glUseProgram(locs.prog);
                        cur_prog = locs.prog;
                        if !static_frame_bound {
                            bind_frame_uniforms(locs, view_proj, lighting);
                            static_frame_bound = true;
                        }
                    }
                    cur_mat_id = u32::MAX;
                    glUniformMatrix4fv(locs.u_model, 1, GL_FALSE, IDENTITY_MAT4.as_ptr());
                    if locs.u_use_instancing >= 0 {
                        glUniform1f(locs.u_use_instancing, 0.0);
                    }
                    bind_material_only_uniforms(locs, &mat);
                    glBindVertexArray(b.vao);
                    glDrawElements(GL_TRIANGLES, b.index_count, GL_UNSIGNED_INT, std::ptr::null());
                    draw_count += 1;
                    tri_count += b.tri_count;
                }
            }

            let count = if pass == 0 { self.opaque_list.len() } else { self.trans_list.len() };
            for i in 0..count {
                let d_idx = if pass == 0 { self.opaque_list[i].1 } else { self.trans_list[i].1 };
                let d = draws[d_idx];
                let Some(g) = self.geometries.get(&d.geom_id) else { continue };
                let mat = self.materials.get(&d.mat_id).copied().unwrap_or_default();

                // Depth test / write
                if mat.depth_test != cur_depth_test {
                    if mat.depth_test { glEnable(GL_DEPTH_TEST); } else { glDisable(GL_DEPTH_TEST); }
                    cur_depth_test = mat.depth_test;
                }
                let want_dw = if pass == 1 && (mat.blending != 0 || !mat.depth_write) { false } else { mat.depth_write };
                if want_dw != cur_depth_write {
                    glDepthMask(if want_dw { GL_TRUE } else { GL_FALSE });
                    cur_depth_write = want_dw;
                }

                // Cull face (flip front/back when world matrix has negative determinant — e.g. mirrored GLTF nodes!)
                let mut want_cull = if d.kind >= 3 { 2 } else { mat.side };
                if want_cull < 2 && d.kind == 0 {
                    let wm = &d.world;
                    let det3 = wm[0] * (wm[5] * wm[10] - wm[6] * wm[9])
                        - wm[4] * (wm[1] * wm[10] - wm[2] * wm[9])
                        + wm[8] * (wm[1] * wm[6] - wm[2] * wm[5]);
                    if det3 < 0.0 {
                        want_cull = if want_cull == 0 { 1 } else { 0 };
                    }
                }
                if want_cull != cur_cull {
                    match want_cull {
                        0 => { glEnable(GL_CULL_FACE); glCullFace(GL_BACK); }
                        1 => { glEnable(GL_CULL_FACE); glCullFace(GL_FRONT); }
                        _ => { glDisable(GL_CULL_FACE); }
                    }
                    cur_cull = want_cull;
                }

                // Blending
                let want_blend = if pass == 0 && !mat.transparent && mat.blending == 0 {
                    0
                } else {
                    match mat.blending {
                        1 => 2, // additive
                        2 => 3, // multiply
                        _ => 1, // normal alpha
                    }
                };
                if want_blend != cur_blend {
                    match want_blend {
                        0 => glDisable(GL_BLEND),
                        1 => {
                            glEnable(GL_BLEND);
                            glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
                        }
                        2 => {
                            glEnable(GL_BLEND);
                            glBlendFunc(GL_SRC_ALPHA, GL_ONE);
                        }
                        _ => {
                            glEnable(GL_BLEND);
                            glBlendFunc(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA);
                        }
                    }
                    cur_blend = want_blend;
                }

                let want_po = mat.polygon_offset.abs() > 0.01;
                if want_po != cur_poly_off {
                    if want_po {
                        glEnable(GL_POLYGON_OFFSET_FILL);
                        glPolygonOffset(mat.polygon_offset, mat.polygon_offset);
                    } else {
                        glDisable(GL_POLYGON_OFFSET_FILL);
                    }
                    cur_poly_off = want_po;
                }

                // Texture
                let tex_gl = if mat.tex_id != 0 {
                    self.textures.get(&mat.tex_id).copied().unwrap_or(self.white_tex)
                } else {
                    self.white_tex
                };
                if tex_gl != cur_tex {
                    glActiveTexture(GL_TEXTURE0);
                    glBindTexture(GL_TEXTURE_2D, tex_gl);
                    cur_tex = tex_gl;
                }

                match d.kind {
                    3 => {
                        // Points
                        if cur_prog != self.prog_points.prog {
                            glUseProgram(self.prog_points.prog);
                            glUniformMatrix4fv(self.prog_points.u_view_proj, 1, GL_FALSE, view_proj.as_ptr());
                            glUniform1i(self.prog_points.u_map, 0);
                            glUniform1f(self.prog_points.u_scale_h, self.render_h as f32 * 0.5);
                            cur_prog = self.prog_points.prog;
                        }
                        glUniformMatrix4fv(self.prog_points.u_model, 1, GL_FALSE, d.world.as_ptr());
                        glUniform1f(self.prog_points.u_point_size, mat.point_size);
                        glUniform4f(self.prog_points.u_color, mat.color[0], mat.color[1], mat.color[2], mat.color[3]);
                        glUniform1f(self.prog_points.u_has_map, if mat.tex_id != 0 { 1.0 } else { 0.0 });
                        glBindVertexArray(g.vao);
                        glDrawArrays(GL_POINTS, 0, g.vertex_count);
                        draw_count += 1;
                    }
                    4 | 5 => {
                        // Lines / LineStrip
                        if cur_prog != self.prog_lines.prog {
                            glUseProgram(self.prog_lines.prog);
                            glUniformMatrix4fv(self.prog_lines.u_view_proj, 1, GL_FALSE, view_proj.as_ptr());
                            cur_prog = self.prog_lines.prog;
                        }
                        glUniformMatrix4fv(self.prog_lines.u_model, 1, GL_FALSE, d.world.as_ptr());
                        glUniform4f(self.prog_lines.u_color, mat.color[0], mat.color[1], mat.color[2], mat.color[3]);
                        glBindVertexArray(g.vao);
                        glDrawArrays(if d.kind == 5 { GL_LINE_STRIP } else { GL_LINES }, 0, g.vertex_count);
                        draw_count += 1;
                    }
                    2 if g.skinned && d.bone_count > 0 => {
                        // SkinnedMesh
                        let locs = &self.prog_skinned;
                        if cur_prog != locs.prog {
                            glUseProgram(locs.prog);
                            cur_prog = locs.prog;
                            if !skinned_frame_bound {
                                bind_frame_uniforms(locs, view_proj, lighting);
                                skinned_frame_bound = true;
                            }
                        }
                        // Pack column-major 4x4 bones into row-major 3x4 vec4s for BoneBlock UBO
                        let nb = (d.bone_count as usize).min(128);
                        if d.bone_offset + nb * 16 <= bone_data.len() {
                            for b in 0..nb {
                                let m = &bone_data[d.bone_offset + b * 16..d.bone_offset + b * 16 + 16];
                                let dst = b * 12;
                                // Row 0
                                self.bone_3x4_scratch[dst] = m[0];
                                self.bone_3x4_scratch[dst + 1] = m[4];
                                self.bone_3x4_scratch[dst + 2] = m[8];
                                self.bone_3x4_scratch[dst + 3] = m[12];
                                // Row 1
                                self.bone_3x4_scratch[dst + 4] = m[1];
                                self.bone_3x4_scratch[dst + 5] = m[5];
                                self.bone_3x4_scratch[dst + 6] = m[9];
                                self.bone_3x4_scratch[dst + 7] = m[13];
                                // Row 2
                                self.bone_3x4_scratch[dst + 8] = m[2];
                                self.bone_3x4_scratch[dst + 9] = m[6];
                                self.bone_3x4_scratch[dst + 10] = m[10];
                                self.bone_3x4_scratch[dst + 11] = m[14];
                            }
                            glBindBuffer(GL_UNIFORM_BUFFER, self.bone_ubo);
                            glBufferSubData(
                                GL_UNIFORM_BUFFER,
                                0,
                                (nb * 48) as GLsizeiptr,
                                self.bone_3x4_scratch.as_ptr() as *const c_void,
                            );
                        }
                        bind_material_uniforms(locs, &d.world, &mat, false);
                        glBindVertexArray(g.vao);
                        if g.ibo != 0 {
                            glDrawElements(g.mode, g.index_count, GL_UNSIGNED_INT, std::ptr::null());
                            tri_count += (g.index_count / 3) as u32;
                        } else {
                            glDrawArrays(g.mode, 0, g.vertex_count);
                            tri_count += (g.vertex_count / 3) as u32;
                        }
                        draw_count += 1;
                    }
                    _ => {
                        // Static or Instanced Mesh
                        let locs = &self.prog_static;
                        let prog_changed = cur_prog != locs.prog;
                        if prog_changed {
                            glUseProgram(locs.prog);
                            cur_prog = locs.prog;
                            cur_mat_id = u32::MAX;
                            if !static_frame_bound {
                                bind_frame_uniforms(locs, view_proj, lighting);
                                static_frame_bound = true;
                            }
                        }
                        let is_inst = d.kind == 1 && d.instance_count > 0 && !g.skinned;
                        glUniformMatrix4fv(locs.u_model, 1, GL_FALSE, d.world.as_ptr());
                        if locs.u_use_instancing >= 0 {
                            glUniform1f(locs.u_use_instancing, if is_inst { 1.0 } else { 0.0 });
                        }
                        if prog_changed || d.mat_id != cur_mat_id {
                            bind_material_only_uniforms(locs, &mat);
                            cur_mat_id = d.mat_id;
                        }
                        glBindVertexArray(g.vao);
                        if is_inst {
                            let byte_off = d.instance_offset * 4;
                            let inst_stride = (20 * 4) as GLsizei;
                            glBindBuffer(GL_ARRAY_BUFFER, self.inst_vbo);
                            for k in 0..4u32 {
                                glVertexAttribPointer(
                                    4 + k,
                                    4,
                                    GL_FLOAT,
                                    GL_FALSE,
                                    inst_stride,
                                    (byte_off + (k as usize) * 16) as *const c_void,
                                );
                            }
                            glVertexAttribPointer(
                                8,
                                4,
                                GL_FLOAT,
                                GL_FALSE,
                                inst_stride,
                                (byte_off + 64) as *const c_void,
                            );
                            if g.ibo != 0 {
                                glDrawElementsInstanced(g.mode, g.index_count, GL_UNSIGNED_INT, std::ptr::null(), d.instance_count as GLsizei);
                                tri_count += ((g.index_count / 3) as u32) * d.instance_count;
                            } else {
                                glDrawArraysInstanced(g.mode, 0, g.vertex_count, d.instance_count as GLsizei);
                                tri_count += ((g.vertex_count / 3) as u32) * d.instance_count;
                            }
                        } else {
                            if g.ibo != 0 {
                                glDrawElements(g.mode, g.index_count, GL_UNSIGNED_INT, std::ptr::null());
                                tri_count += (g.index_count / 3) as u32;
                            } else {
                                glDrawArrays(g.mode, 0, g.vertex_count);
                                tri_count += (g.vertex_count / 3) as u32;
                            }
                        }
                        draw_count += 1;
                    }
                }
            }
        }

        // Composite native PocketJS UI tree directly over the 3D scene in the exact same GLES3 pass!
        if let Some((pui, paint_fn)) = pocket_ui {
            pui.render(self.render_w, self.render_h, paint_fn);
            // Restore depth state cleanly so next frame never starts with depth test disabled
            glEnable(GL_DEPTH_TEST);
            glDepthMask(GL_TRUE);
        } else if self.hud_valid {
            glDisable(GL_DEPTH_TEST);
            glDepthMask(GL_FALSE);
            glDisable(GL_CULL_FACE);
            glDisable(GL_POLYGON_OFFSET_FILL);
            glEnable(GL_BLEND);
            glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
            glUseProgram(self.prog_hud.prog);
            glActiveTexture(GL_TEXTURE0);
            glBindTexture(GL_TEXTURE_2D, self.hud_tex);
            glUniform1i(self.prog_hud.u_hud_tex, 0);
            glBindVertexArray(self.empty_vao);
            glDrawArrays(GL_TRIANGLES, 0, 3);
        }

        // Adreno TBDR win: discard depth attachment so GPU doesn't flush GMEM depth back to RAM!
        let depth_att = [GL_DEPTH_ATTACHMENT];
        glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, depth_att.as_ptr());

        let cpu_gl_ms = t_gl_start.elapsed().as_secs_f32() * 1000.0;
        eglSwapBuffers(self.dpy, self.surf);

        FrameStats {
            draws: draw_count,
            culled,
            triangles: tri_count,
            render_w: self.render_w,
            render_h: self.render_h,
            cpu_gl_ms,
        }
    }

    pub unsafe fn destroy(&mut self) {
        self.clear_scene_resources();
        eglMakeCurrent(self.dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if self.surf != EGL_NO_SURFACE {
            eglDestroySurface(self.dpy, self.surf);
            self.surf = EGL_NO_SURFACE;
        }
        if self.ctx != EGL_NO_CONTEXT {
            eglDestroyContext(self.dpy, self.ctx);
            self.ctx = EGL_NO_CONTEXT;
        }
        if self.dpy != EGL_NO_DISPLAY {
            eglTerminate(self.dpy);
            self.dpy = EGL_NO_DISPLAY;
        }
        if !self.window.is_null() {
            ANativeWindow_release(self.window);
            self.window = std::ptr::null_mut();
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn compute_scaled_size(phys_w: i32, phys_h: i32, tier: usize) -> (i32, i32) {
    // 0=1080p, 1=900p, 2=720p, 3=540p, 4=480p, 5=360p
    let target_h = match tier {
        0 => 1080,
        1 => 900,
        2 => 720,
        3 => 540,
        4 => 480,
        _ => 360,
    };
    let pw = phys_w.max(320);
    let ph = phys_h.max(240);
    if ph <= target_h {
        return ((pw + 1) & !1, (ph + 1) & !1);
    }
    let scale = target_h as f32 / ph as f32;
    let rw = ((pw as f32 * scale).round() as i32).max(320) & !1;
    let rh = target_h & !1;
    (rw, rh)
}

unsafe fn uloc(prog: GLuint, name: &[u8]) -> GLint {
    glGetUniformLocation(prog, name.as_ptr() as *const c_char)
}

unsafe fn build_forward_locs(prog: GLuint) -> ForwardLocs {
    ForwardLocs {
        prog,
        u_view_proj: uloc(prog, b"uViewProj\0"),
        u_model: uloc(prog, b"uModel\0"),
        u_use_instancing: uloc(prog, b"uUseInstancing\0"),
        u_wind_amp: uloc(prog, b"uWindAmp\0"),
        u_time: uloc(prog, b"uTime\0"),
        u_uv_transform: uloc(prog, b"uUvTransform\0"),
        u_map: uloc(prog, b"uMap\0"),
        u_color: uloc(prog, b"uColor\0"),
        u_emissive: uloc(prog, b"uEmissive\0"),
        u_mat_params: uloc(prog, b"uMatParams\0"),
        u_mat_extra: uloc(prog, b"uMatExtra\0"),
        u_dir_dir: uloc(prog, b"uDirLightDir\0"),
        u_dir_col: uloc(prog, b"uDirLightColor\0"),
        u_hemi_sky: uloc(prog, b"uHemiSky\0"),
        u_hemi_gnd: uloc(prog, b"uHemiGround\0"),
        u_cam_pos: uloc(prog, b"uCamPos\0"),
        u_fog_col: uloc(prog, b"uFogColor\0"),
        u_fog_params: uloc(prog, b"uFogParams\0"),
    }
}

unsafe fn bind_frame_uniforms(locs: &ForwardLocs, view_proj: &[f32; 16], l: &FrameLighting) {
    glUniformMatrix4fv(locs.u_view_proj, 1, GL_FALSE, view_proj.as_ptr());
    glUniform1i(locs.u_map, 0);
    glUniform1f(locs.u_time, l.time_sec);
    glUniform3f(locs.u_dir_dir, l.dir_dir[0], l.dir_dir[1], l.dir_dir[2]);
    glUniform3f(locs.u_dir_col, l.dir_color[0], l.dir_color[1], l.dir_color[2]);
    glUniform3f(locs.u_hemi_sky, l.hemi_sky[0], l.hemi_sky[1], l.hemi_sky[2]);
    glUniform3f(locs.u_hemi_gnd, l.hemi_ground[0], l.hemi_ground[1], l.hemi_ground[2]);
    glUniform3f(locs.u_cam_pos, l.cam_pos[0], l.cam_pos[1], l.cam_pos[2]);
    glUniform3f(locs.u_fog_col, l.fog_color[0], l.fog_color[1], l.fog_color[2]);
    glUniform4f(locs.u_fog_params, l.fog_params[0], l.fog_params[1], l.fog_params[2], l.fog_params[3]);
}

unsafe fn bind_material_only_uniforms(locs: &ForwardLocs, mat: &GpuMaterial) {
    if locs.u_wind_amp >= 0 {
        glUniform1f(locs.u_wind_amp, mat.wind_amp);
    }
    glUniform4f(
        locs.u_uv_transform,
        mat.uv_transform[0],
        mat.uv_transform[1],
        mat.uv_transform[2],
        mat.uv_transform[3],
    );
    glUniform4f(locs.u_color, mat.color[0], mat.color[1], mat.color[2], mat.color[3]);
    glUniform4f(locs.u_emissive, mat.emissive[0], mat.emissive[1], mat.emissive[2], mat.emissive[3]);
    glUniform4f(
        locs.u_mat_params,
        if mat.tex_id != 0 { 1.0 } else { 0.0 },
        mat.alpha_test,
        if mat.unlit { 1.0 } else { 0.0 },
        if mat.vertex_colors { 1.0 } else { 0.0 },
    );
    glUniform4f(locs.u_mat_extra, mat.roughness, mat.metalness, mat.glaze, 0.0);
}

unsafe fn bind_material_uniforms(locs: &ForwardLocs, world: &[f32; 16], mat: &GpuMaterial, is_inst: bool) {
    glUniformMatrix4fv(locs.u_model, 1, GL_FALSE, world.as_ptr());
    if locs.u_use_instancing >= 0 {
        glUniform1f(locs.u_use_instancing, if is_inst { 1.0 } else { 0.0 });
    }
    bind_material_only_uniforms(locs, mat);
}

unsafe fn compile_shader(ty: GLenum, src: &str) -> Result<GLuint, String> {
    let sh = glCreateShader(ty);
    let ptr = src.as_ptr() as *const GLchar;
    let len = src.len() as GLint;
    glShaderSource(sh, 1, &ptr, &len);
    glCompileShader(sh);
    let mut ok: GLint = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &mut ok);
    if ok == 0 {
        let mut buf = [0u8; 1024];
        let mut out_len = 0;
        glGetShaderInfoLog(sh, 1024, &mut out_len, buf.as_mut_ptr() as *mut GLchar);
        let msg = String::from_utf8_lossy(&buf[..out_len.max(0) as usize]).into_owned();
        glDeleteShader(sh);
        return Err(format!("Shader compile error: {}", msg));
    }
    Ok(sh)
}

unsafe fn compile_program(vs_src: &str, fs_src: &str) -> Result<GLuint, String> {
    let vs = compile_shader(GL_VERTEX_SHADER, vs_src)?;
    let fs = compile_shader(GL_FRAGMENT_SHADER, fs_src)?;
    let prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    let mut ok: GLint = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &mut ok);
    if ok == 0 {
        let mut buf = [0u8; 1024];
        let mut out_len = 0;
        glGetProgramInfoLog(prog, 1024, &mut out_len, buf.as_mut_ptr() as *mut GLchar);
        let msg = String::from_utf8_lossy(&buf[..out_len.max(0) as usize]).into_owned();
        glDeleteProgram(prog);
        return Err(format!("Program link error: {}", msg));
    }
    Ok(prog)
}

fn extract_frustum_planes(m: &[f32; 16]) -> [[f32; 4]; 6] {
    // Column-major viewProj -> rows
    let r0 = [m[0], m[4], m[8], m[12]];
    let r1 = [m[1], m[5], m[9], m[13]];
    let r2 = [m[2], m[6], m[10], m[14]];
    let r3 = [m[3], m[7], m[11], m[15]];
    let mut planes = [
        [r3[0] + r0[0], r3[1] + r0[1], r3[2] + r0[2], r3[3] + r0[3]], // left
        [r3[0] - r0[0], r3[1] - r0[1], r3[2] - r0[2], r3[3] - r0[3]], // right
        [r3[0] + r1[0], r3[1] + r1[1], r3[2] + r1[2], r3[3] + r1[3]], // bottom
        [r3[0] - r1[0], r3[1] - r1[1], r3[2] - r1[2], r3[3] - r1[3]], // top
        [r3[0] + r2[0], r3[1] + r2[1], r3[2] + r2[2], r3[3] + r2[3]], // near
        [r3[0] - r2[0], r3[1] - r2[1], r3[2] - r2[2], r3[3] - r2[3]], // far
    ];
    for p in &mut planes {
        let l = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt().max(1e-6);
        p[0] /= l;
        p[1] /= l;
        p[2] /= l;
        p[3] /= l;
    }
    planes
}

fn sphere_in_frustum(planes: &[[f32; 4]; 6], w: &[f32; 16], s: [f32; 4]) -> bool {
    let cx = w[0] * s[0] + w[4] * s[1] + w[8] * s[2] + w[12];
    let cy = w[1] * s[0] + w[5] * s[1] + w[9] * s[2] + w[13];
    let cz = w[2] * s[0] + w[6] * s[1] + w[10] * s[2] + w[14];
    let sx = (w[0] * w[0] + w[1] * w[1] + w[2] * w[2]).sqrt();
    let sy = (w[4] * w[4] + w[5] * w[5] + w[6] * w[6]).sqrt();
    let sz = (w[8] * w[8] + w[9] * w[9] + w[10] * w[10]).sqrt();
    let r = s[3] * sx.max(sy).max(sz).max(0.01) * 1.15;
    for p in planes {
        if p[0] * cx + p[1] * cy + p[2] * cz + p[3] < -r {
            return false;
        }
    }
    true
}
