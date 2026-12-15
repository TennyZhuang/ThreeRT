#![allow(non_snake_case)]

mod ffi;
mod gles;
mod mesh_lod;
mod pocket_ui;

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_char, c_void};
use std::time::Instant;

use ffi::*;
use gles::{DrawItem, FrameLighting, GlesRenderer, GpuMaterial};
use pocket_ui::PocketUi;

// ---------------------------------------------------------------------------
// Engine State (lives exclusively on the dedicated Engine/GL+JS thread)
// ---------------------------------------------------------------------------

struct JavaCallbacks {
    host_obj: jobject, // GlobalRef
    m_read_asset: jmethodID,
    m_fetch_start: jmethodID,
    m_decode_image_start: jmethodID,
    m_render_hud: jmethodID,
    m_render_canvas2d: jmethodID,
    m_report_metrics: jmethodID,
    _m_measure_text: jmethodID,
    _m_paint_text: jmethodID,
}

struct Engine {
    renderer: Option<GlesRenderer>,
    pocket_ui: Option<PocketUi>,
    js_ctx: JSGlobalContextRef,
    _fn_class: JSClassRef,
    start_time: Instant,
    java: Option<JavaCallbacks>,
    cur_env: *mut JNIEnv,
    draws_scratch: Vec<DrawItem>,
    // Rolling perf metrics for adaptive resolution & logcat reporting
    frame_count: u64,
    last_log_time: Instant,
    last_log_frames: u64,
    last_frame_ms: f32,
    slow_streak: u32,
    fast_streak: u32,
    last_draws: u32,
    last_culled: u32,
    last_tris: u32,
}

#[derive(Clone, Copy)]
struct TextJniCtx {
    env: *mut JNIEnv,
    host_obj: jobject,
    m_measure: jmethodID,
    m_paint: jmethodID,
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
    static TEXT_JNI: Cell<Option<TextJniCtx>> = const { Cell::new(None) };
    static MEASURE_CACHE: RefCell<HashMap<(u8, u32, u32, String), (f32, f32)>> = RefCell::new(HashMap::new());
}

unsafe fn jni_measure_text(text: &str, slot: u8, tracking: f32, line_height: f32) -> (f32, f32) {
    if text.is_empty() {
        return (0.0, 0.0);
    }
    let key = (slot, tracking.to_bits(), line_height.to_bits(), text.to_owned());
    if let Some(res) = MEASURE_CACHE.with(|c| c.borrow().get(&key).copied()) {
        return res;
    }
    let Some(jctx) = TEXT_JNI.with(|c| c.get()) else {
        return (text.chars().count() as f32 * 8.0, 18.0);
    };
    if jctx.env.is_null() || jctx.m_measure.is_null() {
        return (text.chars().count() as f32 * 8.0, 18.0);
    }
    let env = jctx.env;
    let fns = &**env;
    let jtxt = rust_to_jstring(env, text);
    let lh_arg: f64 = if line_height.is_finite() { line_height as f64 } else { -1.0 };
    let res = (fns.CallObjectMethod)(
        env,
        jctx.host_obj,
        jctx.m_measure,
        jtxt,
        slot as jint,
        tracking as f64,
        lh_arg,
    );
    (fns.DeleteLocalRef)(env, jtxt);
    let out = if (fns.ExceptionCheck)(env) != 0 {
        (fns.ExceptionClear)(env);
        (text.chars().count() as f32 * 8.0, 18.0)
    } else if !res.is_null() {
        let bytes = jbytearray_to_vec(env, res);
        (fns.DeleteLocalRef)(env, res);
        if bytes.len() >= 8 {
            let w = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
            let h = f32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
            (w.max(0.0), h.max(0.0))
        } else {
            (text.chars().count() as f32 * 8.0, 18.0)
        }
    } else {
        (text.chars().count() as f32 * 8.0, 18.0)
    };
    MEASURE_CACHE.with(|c| {
        let mut map = c.borrow_mut();
        if map.len() >= 4096 {
            map.clear();
        }
        map.insert(key, out);
    });
    out
}

unsafe fn jni_paint_text(
    text: &str,
    slot: u8,
    align: u8,
    box_w: f32,
    line_h: f32,
    tracking: f32,
    scale: f32,
) -> Option<(i32, i32, Vec<u8>)> {
    let jctx = TEXT_JNI.with(|c| c.get())?;
    if jctx.env.is_null() || jctx.m_paint.is_null() {
        return None;
    }
    let env = jctx.env;
    let fns = &**env;
    let jtxt = rust_to_jstring(env, text);
    let bw_arg: f64 = if box_w.is_finite() { box_w as f64 } else { -1.0 };
    let lh_arg: f64 = if line_h.is_finite() { line_h as f64 } else { -1.0 };
    let res = (fns.CallObjectMethod)(
        env,
        jctx.host_obj,
        jctx.m_paint,
        jtxt,
        slot as jint,
        align as jint,
        bw_arg,
        lh_arg,
        tracking as f64,
        scale as f64,
    );
    (fns.DeleteLocalRef)(env, jtxt);
    if (fns.ExceptionCheck)(env) != 0 {
        (fns.ExceptionClear)(env);
        return None;
    }
    if res.is_null() {
        return None;
    }
    let bytes = jbytearray_to_vec(env, res);
    (fns.DeleteLocalRef)(env, res);
    if bytes.len() < 8 {
        return None;
    }
    let w = i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let h = i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if w <= 0 || h <= 0 || bytes.len() < 8 + (w * h * 4) as usize {
        return None;
    }
    Some((w, h, bytes[8..].to_vec()))
}

// ---------------------------------------------------------------------------
// JSC Helpers
// ---------------------------------------------------------------------------

unsafe fn js_str(s: &str) -> JSStringRef {
    let mut buf = Vec::with_capacity(s.len() + 1);
    buf.extend_from_slice(s.as_bytes());
    buf.push(0);
    JSStringCreateWithUTF8CString(buf.as_ptr() as *const c_char)
}

unsafe fn js_to_string(ctx: JSContextRef, val: JSValueRef) -> String {
    if val.is_null() || JSValueIsUndefined(ctx, val) || JSValueIsNull(ctx, val) {
        return String::new();
    }
    let mut exc: JSValueRef = std::ptr::null_mut();
    let s = JSValueToStringCopy(ctx, val, &mut exc);
    if s.is_null() {
        return String::new();
    }
    let len = JSStringGetLength(s);
    let ptr = JSStringGetCharactersPtr(s);
    let out = if !ptr.is_null() && len > 0 {
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    } else {
        String::new()
    };
    JSStringRelease(s);
    out
}

unsafe fn js_to_f64(ctx: JSContextRef, val: JSValueRef) -> f64 {
    if val.is_null() || JSValueIsUndefined(ctx, val) || JSValueIsNull(ctx, val) {
        return 0.0;
    }
    let mut exc: JSValueRef = std::ptr::null_mut();
    let n = JSValueToNumber(ctx, val, &mut exc);
    if n.is_finite() { n } else { 0.0 }
}

unsafe fn js_typed_bytes<'a>(ctx: JSContextRef, val: JSValueRef) -> Option<&'a [u8]> {
    if val.is_null() || JSValueIsUndefined(ctx, val) || JSValueIsNull(ctx, val) {
        return None;
    }
    let mut exc: JSValueRef = std::ptr::null_mut();
    let ty = JSValueGetTypedArrayType(ctx, val, &mut exc);
    if !exc.is_null() || ty == kJSTypedArrayTypeNone {
        return None;
    }
    let obj = val as JSObjectRef;
    if ty == kJSTypedArrayTypeArrayBuffer {
        let ptr = JSObjectGetArrayBufferBytesPtr(ctx, obj, &mut exc) as *const u8;
        let len = JSObjectGetArrayBufferByteLength(ctx, obj, &mut exc);
        if ptr.is_null() || len == 0 {
            return None;
        }
        return Some(std::slice::from_raw_parts(ptr, len));
    }
    let base = JSObjectGetTypedArrayBytesPtr(ctx, obj, &mut exc) as *const u8;
    let off = JSObjectGetTypedArrayByteOffset(ctx, obj, &mut exc);
    let len = JSObjectGetTypedArrayByteLength(ctx, obj, &mut exc);
    if base.is_null() || len == 0 {
        return None;
    }
    Some(std::slice::from_raw_parts(base.add(off), len))
}

unsafe fn js_f32_slice<'a>(ctx: JSContextRef, val: JSValueRef) -> Option<&'a [f32]> {
    let bytes = js_typed_bytes(ctx, val)?;
    if bytes.len() < 4 || (bytes.as_ptr() as usize) % 4 != 0 {
        return None;
    }
    Some(std::slice::from_raw_parts(bytes.as_ptr() as *const f32, bytes.len() / 4))
}

unsafe fn js_i32_slice<'a>(ctx: JSContextRef, val: JSValueRef) -> Option<&'a [i32]> {
    let bytes = js_typed_bytes(ctx, val)?;
    if bytes.len() < 4 || (bytes.as_ptr() as usize) % 4 != 0 {
        return None;
    }
    Some(std::slice::from_raw_parts(bytes.as_ptr() as *const i32, bytes.len() / 4))
}

unsafe fn js_u32_slice<'a>(ctx: JSContextRef, val: JSValueRef) -> Option<&'a [u32]> {
    let bytes = js_typed_bytes(ctx, val)?;
    if bytes.len() < 4 || (bytes.as_ptr() as usize) % 4 != 0 {
        return None;
    }
    Some(std::slice::from_raw_parts(bytes.as_ptr() as *const u32, bytes.len() / 4))
}

unsafe fn bytes_to_js_uint8array(ctx: JSContextRef, bytes: &[u8]) -> JSValueRef {
    let mut exc: JSValueRef = std::ptr::null_mut();
    let arr = JSObjectMakeTypedArray(ctx, kJSTypedArrayTypeUint8Array, bytes.len(), &mut exc);
    if arr.is_null() || !exc.is_null() {
        return JSValueMakeNull(ctx);
    }
    if !bytes.is_empty() {
        let ptr = JSObjectGetTypedArrayBytesPtr(ctx, arr, &mut exc) as *mut u8;
        if !ptr.is_null() {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
        }
    }
    arr
}

unsafe fn eval_script(ctx: JSContextRef, code: &str, url: &str) {
    let s_code = js_str(code);
    let s_url = js_str(url);
    let mut exc: JSValueRef = std::ptr::null_mut();
    JSEvaluateScript(ctx, s_code, std::ptr::null_mut(), s_url, 1, &mut exc);
    JSStringRelease(s_code);
    JSStringRelease(s_url);
    if !exc.is_null() {
        log_js_exception(ctx, exc, url);
    }
}

unsafe fn log_js_exception(ctx: JSContextRef, exc: JSValueRef, where_tag: &str) {
    let msg = js_to_string(ctx, exc);
    let mut stack = String::new();
    if JSValueIsObject(ctx, exc) {
        let k = js_str("stack");
        let mut e2 = std::ptr::null_mut();
        let sv = JSObjectGetProperty(ctx, exc as JSObjectRef, k, &mut e2);
        JSStringRelease(k);
        if !sv.is_null() && !JSValueIsUndefined(ctx, sv) {
            stack = js_to_string(ctx, sv);
        }
    }
    log_err(&format!("[JS ERROR @ {}] {} | {}", where_tag, msg, stack));
}

unsafe fn call_global_fn(ctx: JSContextRef, name: &str, args: &[JSValueRef]) {
    let g = JSContextGetGlobalObject(ctx);
    let k = js_str(name);
    let mut exc: JSValueRef = std::ptr::null_mut();
    let f = JSObjectGetProperty(ctx, g, k, &mut exc);
    JSStringRelease(k);
    if f.is_null() || !JSValueIsObject(ctx, f) {
        return;
    }
    JSObjectCallAsFunction(ctx, f as JSObjectRef, g, args.len(), args.as_ptr(), &mut exc);
    if !exc.is_null() {
        log_js_exception(ctx, exc, name);
    }
}

// ---------------------------------------------------------------------------
// Native Bridge Dispatch (IDs stored in JSObject private pointer!)
// ---------------------------------------------------------------------------

const FN_LOG: usize = 1;
const FN_NOW: usize = 2;
const FN_READ_ASSET: usize = 3;
const FN_FETCH_START: usize = 4;
const FN_DECODE_IMAGE_START: usize = 5;
const FN_UPLOAD_GEOM: usize = 6;
const FN_UPLOAD_TEX: usize = 7;
const FN_UPSERT_MAT: usize = 8;
const FN_RENDER_FRAME: usize = 9;
const FN_CLEAR_SCENE: usize = 10;
const FN_SET_RES_TIER: usize = 11;
const FN_DRAW_HUD: usize = 12;
const FN_RENDER_CANVAS2D: usize = 13;
const FN_GC: usize = 14;
const FN_GET_SURFACE_SIZE: usize = 15;
const FN_SET_RES_HEIGHT: usize = 16;

// PocketJS Native HostOps (__pocket.*)
const PK_CREATE_NODE: usize = 101;
const PK_DESTROY_NODE: usize = 102;
const PK_INSERT_BEFORE: usize = 103;
const PK_REMOVE_CHILD: usize = 104;
const PK_SET_PROP: usize = 105;
const PK_SET_TEXT: usize = 106;
const PK_MEASURE_TEXT: usize = 107;
const PK_UPLOAD_IMG_ENTRY: usize = 108;
const PK_UPLOAD_RGBA: usize = 109;
const PK_FREE_TEXTURE: usize = 110;
const PK_SET_IMAGE: usize = 111;
const PK_HIT_TEST: usize = 112;
const PK_LAYOUT_OF: usize = 113;
const PK_SET_VIEWPORT: usize = 114;
const PK_RESET: usize = 115;
const PK_SET_PROPS_BATCH: usize = 116;
const PK_LOAD_STYLES: usize = 117;
const PK_SET_STYLE: usize = 118;
const PK_SET_FOCUS: usize = 119;
const PK_TICK: usize = 120;
const PK_SET_ACTIVE: usize = 121;

unsafe extern "C" fn native_dispatch(
    ctx: JSContextRef,
    function: JSObjectRef,
    _this_obj: JSObjectRef,
    argc: usize,
    argv: *const JSValueRef,
    _exception: *mut JSValueRef,
) -> JSValueRef {
    let fn_id = JSObjectGetPrivate(function) as usize;
    let args = if argc > 0 && !argv.is_null() {
        std::slice::from_raw_parts(argv, argc)
    } else {
        &[]
    };

    ENGINE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(eng) = guard.as_mut() else {
            return JSValueMakeUndefined(ctx);
        };

        match fn_id {
            FN_LOG => {
                let lvl = if argc >= 1 { js_to_f64(ctx, args[0]) as i32 } else { 0 };
                let msg = if argc >= 2 { js_to_string(ctx, args[1]) } else { String::new() };
                match lvl {
                    2 => log_err(&msg),
                    1 => log_warn(&msg),
                    _ => log_info(&msg),
                }
                JSValueMakeUndefined(ctx)
            }
            FN_NOW => {
                let ms = eng.start_time.elapsed().as_secs_f64() * 1000.0;
                JSValueMakeNumber(ctx, ms)
            }
            FN_READ_ASSET => {
                if argc < 1 || eng.cur_env.is_null() {
                    return JSValueMakeNull(ctx);
                }
                let Some(java) = eng.java.as_ref() else { return JSValueMakeNull(ctx) };
                let path = js_to_string(ctx, args[0]);
                let env = eng.cur_env;
                let fns = &**env;
                let jpath = rust_to_jstring(env, &path);
                let res = (fns.CallObjectMethod)(env, java.host_obj, java.m_read_asset, jpath);
                (fns.DeleteLocalRef)(env, jpath);
                if (fns.ExceptionCheck)(env) != 0 {
                    (fns.ExceptionClear)(env);
                    return JSValueMakeNull(ctx);
                }
                if res.is_null() {
                    return JSValueMakeNull(ctx);
                }
                let bytes = jbytearray_to_vec(env, res);
                (fns.DeleteLocalRef)(env, res);
                bytes_to_js_uint8array(ctx, &bytes)
            }
            FN_FETCH_START => {
                if argc >= 2 && !eng.cur_env.is_null() {
                    if let Some(java) = eng.java.as_ref() {
                        let req_id = js_to_f64(ctx, args[0]) as jint;
                        let url = js_to_string(ctx, args[1]);
                        let env = eng.cur_env;
                        let fns = &**env;
                        let jurl = rust_to_jstring(env, &url);
                        (fns.CallVoidMethod)(env, java.host_obj, java.m_fetch_start, req_id, jurl);
                        (fns.DeleteLocalRef)(env, jurl);
                        if (fns.ExceptionCheck)(env) != 0 {
                            (fns.ExceptionClear)(env);
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_DECODE_IMAGE_START => {
                if argc >= 3 && !eng.cur_env.is_null() {
                    if let Some(java) = eng.java.as_ref() {
                        let req_id = js_to_f64(ctx, args[0]) as jint;
                        let max_dim = js_to_f64(ctx, args[2]) as jint;
                        if let Some(bytes) = js_typed_bytes(ctx, args[1]) {
                            let env = eng.cur_env;
                            let fns = &**env;
                            let jarr = vec_to_jbytearray(env, bytes);
                            (fns.CallVoidMethod)(env, java.host_obj, java.m_decode_image_start, req_id, jarr, max_dim);
                            (fns.DeleteLocalRef)(env, jarr);
                            if (fns.ExceptionCheck)(env) != 0 {
                                (fns.ExceptionClear)(env);
                            }
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_UPLOAD_GEOM => {
                // (id, pos, norm, uv, col, colItemSize, skinIdx, skinWt, idx, modeCode, targetTris)
                if argc >= 11 {
                    if let Some(r) = eng.renderer.as_mut() {
                        let id = js_to_f64(ctx, args[0]) as u32;
                        if let Some(pos) = js_f32_slice(ctx, args[1]) {
                            let norm = js_f32_slice(ctx, args[2]);
                            let uv = js_f32_slice(ctx, args[3]);
                            let col = js_f32_slice(ctx, args[4]);
                            let col_size = (js_to_f64(ctx, args[5]) as usize).max(3);
                            let skin_idx = js_f32_slice(ctx, args[6]);
                            let skin_wt = js_f32_slice(ctx, args[7]);
                            let idx = js_u32_slice(ctx, args[8]);
                            let mode = js_to_f64(ctx, args[9]) as u8;
                            let target_tris = js_to_f64(ctx, args[10]) as usize;
                            r.upload_geometry(id, pos, norm, uv, col, col_size, skin_idx, skin_wt, idx, mode, target_tris);
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_UPLOAD_TEX => {
                // (id, w, h, rgba, repeatS, repeatT)
                if argc >= 6 {
                    if let Some(r) = eng.renderer.as_mut() {
                        let id = js_to_f64(ctx, args[0]) as u32;
                        let w = js_to_f64(ctx, args[1]) as i32;
                        let h = js_to_f64(ctx, args[2]) as i32;
                        if let Some(rgba) = js_typed_bytes(ctx, args[3]) {
                            let rep_s = JSValueToBoolean(ctx, args[4]);
                            let rep_t = JSValueToBoolean(ctx, args[5]);
                            r.upload_texture(id, w, h, rgba, rep_s, rep_t);
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_UPSERT_MAT => {
                // (id, floats[20], ints[8])
                if argc >= 3 {
                    if let Some(r) = eng.renderer.as_mut() {
                        let id = js_to_f64(ctx, args[0]) as u32;
                        if let (Some(f), Some(iv)) = (js_f32_slice(ctx, args[1]), js_i32_slice(ctx, args[2])) {
                            if f.len() >= 20 && iv.len() >= 8 {
                                let mat = GpuMaterial {
                                    color: [f[0], f[1], f[2], f[3]],
                                    emissive: [f[4], f[5], f[6], f[7]],
                                    alpha_test: f[8],
                                    roughness: f[9],
                                    metalness: f[10],
                                    glaze: f[11],
                                    uv_transform: [f[12], f[13], f[14], f[15]],
                                    point_size: f[16],
                                    wind_amp: f[17],
                                    polygon_offset: f[18],
                                    tex_id: iv[0].max(0) as u32,
                                    unlit: iv[1] != 0,
                                    vertex_colors: iv[2] != 0,
                                    transparent: iv[3] != 0,
                                    blending: iv[4].clamp(0, 2) as u8,
                                    side: iv[5].clamp(0, 2) as u8,
                                    depth_write: iv[6] != 0,
                                    depth_test: iv[7] != 0,
                                };
                                r.upsert_material(id, mat);
                            }
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_RENDER_FRAME => {
                // (viewProj[16], lighting[24], drawInts[N*8], drawFloats[N*18], drawCount, instF32, boneF32)
                if argc < 7 {
                    return JSValueMakeUndefined(ctx);
                }
                let Some(r) = eng.renderer.as_mut() else {
                    return JSValueMakeUndefined(ctx);
                };
                let Some(vp_sl) = js_f32_slice(ctx, args[0]) else { return JSValueMakeUndefined(ctx) };
                let Some(lt_sl) = js_f32_slice(ctx, args[1]) else { return JSValueMakeUndefined(ctx) };
                if vp_sl.len() < 16 || lt_sl.len() < 24 {
                    return JSValueMakeUndefined(ctx);
                }
                let raw_draw_count = js_to_f64(ctx, args[4]) as i32;
                let reuse_prev = raw_draw_count < 0;
                let draw_count = if raw_draw_count > 0 { raw_draw_count as usize } else { 0 };
                let di_opt = if reuse_prev { None } else { js_i32_slice(ctx, args[2]) };
                let df_opt = if reuse_prev { None } else { js_f32_slice(ctx, args[3]) };
                let inst_sl = if reuse_prev { &[] } else { js_f32_slice(ctx, args[5]).unwrap_or(&[]) };
                let bone_sl = if reuse_prev { &[] } else { js_f32_slice(ctx, args[6]).unwrap_or(&[]) };

                let mut vp = [0.0f32; 16];
                vp.copy_from_slice(&vp_sl[..16]);

                let lighting = FrameLighting {
                    clear_color: [lt_sl[0], lt_sl[1], lt_sl[2], lt_sl[3]],
                    dir_dir: [lt_sl[4], lt_sl[5], lt_sl[6]],
                    dir_color: [lt_sl[7], lt_sl[8], lt_sl[9]],
                    hemi_sky: [lt_sl[10], lt_sl[11], lt_sl[12]],
                    hemi_ground: [lt_sl[13], lt_sl[14], lt_sl[15]],
                    cam_pos: [lt_sl[16], lt_sl[17], lt_sl[18]],
                    fog_color: [lt_sl[19], lt_sl[20], lt_sl[21]],
                    fog_params: [lt_sl[22], lt_sl[23], if lt_sl.len() > 24 { lt_sl[24] } else { 0.0 }, if lt_sl.len() > 25 { lt_sl[25] } else { 0.0 }],
                    time_sec: eng.start_time.elapsed().as_secs_f32(),
                    bg_tex_id: if lt_sl.len() > 26 { lt_sl[26].max(0.0) as u32 } else { 0 },
                };

                if !reuse_prev {
                    eng.draws_scratch.clear();
                    if draw_count > 0 {
                        if let (Some(di), Some(df)) = (di_opt, df_opt) {
                            let max_n = draw_count.min(di.len() / 8).min(df.len() / 18);
                            eng.draws_scratch.reserve(max_n);
                            for i in 0..max_n {
                                let bi = i * 8;
                                let bf = i * 18;
                                let mut world = [0.0f32; 16];
                                world.copy_from_slice(&df[bf..bf + 16]);
                                eng.draws_scratch.push(DrawItem {
                                    geom_id: di[bi] as u32,
                                    mat_id: di[bi + 1] as u32,
                                    kind: di[bi + 2] as u8,
                                    instance_count: di[bi + 3].max(0) as u32,
                                    instance_offset: di[bi + 4].max(0) as usize,
                                    bone_count: di[bi + 5].max(0) as u32,
                                    bone_offset: di[bi + 6].max(0) as usize,
                                    no_cull: di[bi + 7] != 0,
                                    world,
                                    dist_sq: df[bf + 16],
                                });
                            }
                        }
                    }
                }

                let mut paint_cb = |txt: &str, slot: u8, align: u8, bw: f32, lh: f32, tr: f32, sc: f32| {
                    jni_paint_text(txt, slot, align, bw, lh, tr, sc)
                };
                let pui_arg = eng.pocket_ui.as_mut().map(|p| (p, &mut paint_cb as pocket_ui::PaintTextFn<'_>));
                let stats = r.render_frame(&vp, &lighting, &eng.draws_scratch, inst_sl, bone_sl, reuse_prev, pui_arg);
                let dt_ms = stats.cpu_gl_ms;
                eng.last_frame_ms = eng.last_frame_ms * 0.85 + dt_ms * 0.15;
                eng.last_draws = stats.draws;
                eng.last_culled = stats.culled;
                eng.last_tris = stats.triangles;
                eng.frame_count += 1;

                // Adaptive resolution keeper (stays at or below user-selected min_res_tier; drops at most 1 step if overloaded)
                if eng.last_frame_ms > 13.5 && eng.last_draws > 0 {
                    eng.slow_streak += 1;
                    eng.fast_streak = 0;
                    let max_tier = (r.min_res_tier + 1).min(4);
                    if eng.slow_streak >= 30 && r.res_tier < max_tier {
                        let next = r.res_tier + 1;
                        r.set_resolution_tier(next, false);
                        eng.slow_streak = 0;
                    }
                } else if eng.last_frame_ms < 7.0 {
                    eng.fast_streak += 1;
                    eng.slow_streak = 0;
                    if eng.fast_streak >= 240 && r.res_tier > r.min_res_tier {
                        let next = r.res_tier - 1;
                        r.set_resolution_tier(next, false);
                        eng.fast_streak = 0;
                    }
                } else {
                    eng.slow_streak = eng.slow_streak.saturating_sub(1);
                }

                // Periodic telemetry to logcat (every 2s)
                let elapsed = eng.last_log_time.elapsed().as_secs_f32();
                if elapsed >= 2.0 {
                    let fps = (eng.frame_count - eng.last_log_frames) as f32 / elapsed;
                    log_err(&format!(
                        "PERF fps={:.1} render={:.2}ms draws={} culled={} tris={} res={}x{} lod={}/{} rb={}",
                        fps, eng.last_frame_ms, eng.last_draws, eng.last_culled, eng.last_tris,
                        r.render_w, r.render_h, r.total_final_tris, r.total_orig_tris, r.static_batch_rebuilds
                    ));
                    eng.last_log_time = Instant::now();
                    eng.last_log_frames = eng.frame_count;
                    if !eng.cur_env.is_null() {
                        if let Some(java) = eng.java.as_ref() {
                            let env = eng.cur_env;
                            let fns = &**env;
                            (fns.CallVoidMethod)(
                                env,
                                java.host_obj,
                                java.m_report_metrics,
                                fps as f64,
                                eng.last_frame_ms as f64,
                                eng.last_draws as jint,
                                eng.last_tris as jint,
                                r.render_w as jint,
                                r.render_h as jint,
                            );
                            if (fns.ExceptionCheck)(env) != 0 {
                                (fns.ExceptionClear)(env);
                            }
                        }
                    }
                }

                JSValueMakeNumber(ctx, eng.last_frame_ms as f64)
            }
            FN_CLEAR_SCENE => {
                if let Some(r) = eng.renderer.as_mut() {
                    r.clear_scene_resources();
                }
                JSValueMakeUndefined(ctx)
            }
            FN_SET_RES_TIER => {
                if argc >= 1 {
                    if let Some(r) = eng.renderer.as_mut() {
                        r.set_resolution_tier(js_to_f64(ctx, args[0]) as usize, true);
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_SET_RES_HEIGHT => {
                if argc >= 1 {
                    if let Some(r) = eng.renderer.as_mut() {
                        r.set_resolution_height(js_to_f64(ctx, args[0]) as i32);
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_CREATE_NODE => {
                let ty = if argc >= 1 { js_to_f64(ctx, args[0]) as u8 } else { 0 };
                let id = eng.pocket_ui.as_mut().map_or(0, |p| { p.dirty = true; p.ui.create_node(ty) });
                JSValueMakeNumber(ctx, id as f64)
            }
            PK_DESTROY_NODE => {
                if argc >= 1 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.destroy_node(id);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_INSERT_BEFORE => {
                if argc >= 3 {
                    let parent = js_to_f64(ctx, args[0]) as i32;
                    let child = js_to_f64(ctx, args[1]) as i32;
                    let anchor = js_to_f64(ctx, args[2]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.track_root_child(parent, child);
                        p.ui.insert_before(parent, child, anchor);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_REMOVE_CHILD => {
                if argc >= 2 {
                    let parent = js_to_f64(ctx, args[0]) as i32;
                    let child = js_to_f64(ctx, args[1]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.remove_child(parent, child);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_PROP => {
                if argc >= 3 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    let prop = js_to_f64(ctx, args[1]) as u8;
                    let val = js_to_f64(ctx, args[2]);
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_prop(id, prop, val);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_PROPS_BATCH => {
                if argc >= 3 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    if let (Some(props), Some(vals)) = (js_i32_slice(ctx, args[1]), js_f32_slice(ctx, args[2])) {
                        if let Some(p) = eng.pocket_ui.as_mut() {
                            let n = props.len().min(vals.len());
                            for i in 0..n {
                                p.ui.set_prop(id, props[i] as u8, vals[i] as f64);
                            }
                            p.dirty = true;
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_TEXT => {
                if argc >= 2 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    let txt = js_to_string(ctx, args[1]);
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_text(id, &txt);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_MEASURE_TEXT => {
                let w = if argc >= 2 {
                    let txt = js_to_string(ctx, args[0]);
                    let slot = js_to_f64(ctx, args[1]) as u8;
                    eng.pocket_ui.as_ref().map_or(0.0, |p| p.ui.measure_text(&txt, slot))
                } else {
                    0.0
                };
                JSValueMakeNumber(ctx, w as f64)
            }
            PK_UPLOAD_IMG_ENTRY => {
                let handle = if argc >= 1 {
                    if let (Some(bytes), Some(p)) = (js_typed_bytes(ctx, args[0]), eng.pocket_ui.as_mut()) {
                        p.ui.upload_img_entry(bytes)
                    } else {
                        -1
                    }
                } else {
                    -1
                };
                JSValueMakeNumber(ctx, handle as f64)
            }
            PK_UPLOAD_RGBA => {
                let handle = if argc >= 4 {
                    let w = js_to_f64(ctx, args[0]) as u32;
                    let h = js_to_f64(ctx, args[1]) as u32;
                    let linear = JSValueToBoolean(ctx, args[3]);
                    if let (Some(bytes), Some(p)) = (js_typed_bytes(ctx, args[2]), eng.pocket_ui.as_mut()) {
                        let flags = if linear { pocket_spec::img::FLAG_LINEAR } else { 0 };
                        p.ui.upload_texture_flags(bytes, w, h, pocket_spec::psm::PSM_8888, flags)
                    } else {
                        -1
                    }
                } else {
                    -1
                };
                JSValueMakeNumber(ctx, handle as f64)
            }
            PK_FREE_TEXTURE => {
                if argc >= 1 {
                    let handle = js_to_f64(ctx, args[0]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.free_texture(handle);
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_IMAGE => {
                if argc >= 2 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    let handle = js_to_f64(ctx, args[1]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_image(id, handle);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_HIT_TEST => {
                let hit = if argc >= 2 {
                    let x = js_to_f64(ctx, args[0]) as f32;
                    let y = js_to_f64(ctx, args[1]) as f32;
                    eng.pocket_ui.as_mut().map_or(0, |p| p.ui.hit_test(x, y))
                } else {
                    0
                };
                JSValueMakeNumber(ctx, hit as f64)
            }
            PK_LAYOUT_OF => {
                let rect = if argc >= 1 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    eng.pocket_ui.as_mut().and_then(|p| {
                        p.ensure_layout();
                        p.ui.layout_of(id)
                    })
                } else {
                    None
                };
                let s = match rect {
                    Some((x, y, w, h)) => js_str(&format!("[{:.2},{:.2},{:.2},{:.2}]", x, y, w, h)),
                    None => js_str("[0,0,0,0]"),
                };
                let v = JSValueMakeFromJSONString(ctx, s);
                JSStringRelease(s);
                v
            }
            PK_SET_VIEWPORT => {
                if argc >= 2 {
                    let w = js_to_f64(ctx, args[0]) as f32;
                    let h = js_to_f64(ctx, args[1]) as f32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.set_viewport(w, h);
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_RESET => {
                if let Some(p) = eng.pocket_ui.as_mut() {
                    p.reset_tree();
                }
                JSValueMakeUndefined(ctx)
            }
            PK_LOAD_STYLES => {
                let ok = if argc >= 1 {
                    if let (Some(bytes), Some(p)) = (js_typed_bytes(ctx, args[0]), eng.pocket_ui.as_mut()) {
                        p.dirty = true;
                        p.ui.load_styles(bytes)
                    } else {
                        false
                    }
                } else {
                    false
                };
                JSValueMakeBoolean(ctx, ok)
            }
            PK_SET_STYLE => {
                if argc >= 2 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    let sid = js_to_f64(ctx, args[1]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_style(id, sid);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_FOCUS => {
                if argc >= 1 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_focus(id);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_TICK => {
                if let Some(p) = eng.pocket_ui.as_mut() {
                    if p.ui.has_live_anims() {
                        p.ui.tick();
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            PK_SET_ACTIVE => {
                if argc >= 2 {
                    let id = js_to_f64(ctx, args[0]) as i32;
                    let active = JSValueToBoolean(ctx, args[1]);
                    if let Some(p) = eng.pocket_ui.as_mut() {
                        p.ui.set_active(id, active);
                        p.dirty = true;
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_DRAW_HUD => {
                if argc >= 1 && !eng.cur_env.is_null() {
                    if let Some(java) = eng.java.as_ref() {
                        let json = js_to_string(ctx, args[0]);
                        let env = eng.cur_env;
                        let fns = &**env;
                        let jstr = rust_to_jstring(env, &json);
                        let res = (fns.CallObjectMethod)(env, java.host_obj, java.m_render_hud, jstr);
                        (fns.DeleteLocalRef)(env, jstr);
                        if (fns.ExceptionCheck)(env) != 0 {
                            (fns.ExceptionClear)(env);
                        } else if !res.is_null() {
                            let bytes = jbytearray_to_vec(env, res);
                            (fns.DeleteLocalRef)(env, res);
                            if bytes.len() >= 8 {
                                let w = i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                                let h = i32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
                                if let Some(r) = eng.renderer.as_mut() {
                                    r.upload_hud_bitmap(w, h, &bytes[8..]);
                                }
                            }
                        }
                    }
                }
                JSValueMakeUndefined(ctx)
            }
            FN_RENDER_CANVAS2D => {
                if argc >= 3 && !eng.cur_env.is_null() {
                    if let Some(java) = eng.java.as_ref() {
                        let w = js_to_f64(ctx, args[0]) as jint;
                        let h = js_to_f64(ctx, args[1]) as jint;
                        let json = js_to_string(ctx, args[2]);
                        let env = eng.cur_env;
                        let fns = &**env;
                        let jstr = rust_to_jstring(env, &json);
                        let res = (fns.CallObjectMethod)(env, java.host_obj, java.m_render_canvas2d, w, h, jstr);
                        (fns.DeleteLocalRef)(env, jstr);
                        if (fns.ExceptionCheck)(env) != 0 {
                            (fns.ExceptionClear)(env);
                            return JSValueMakeNull(ctx);
                        }
                        if !res.is_null() {
                            let bytes = jbytearray_to_vec(env, res);
                            (fns.DeleteLocalRef)(env, res);
                            return bytes_to_js_uint8array(ctx, &bytes);
                        }
                    }
                }
                JSValueMakeNull(ctx)
            }
            FN_GC => {
                JSGarbageCollect(ctx);
                JSValueMakeUndefined(ctx)
            }
            FN_GET_SURFACE_SIZE => {
                let (w, h) = match eng.renderer.as_ref() {
                    Some(r) => (r.phys_w, r.phys_h),
                    None => (1280, 720),
                };
                let s = js_str(&format!("[{},{}]", w, h));
                let v = JSValueMakeFromJSONString(ctx, s);
                JSStringRelease(s);
                v
            }
            _ => JSValueMakeUndefined(ctx),
        }
    })
}

unsafe fn install_native_bindings(ctx: JSContextRef, fn_class: JSClassRef) {
    let g = JSContextGetGlobalObject(ctx);
    let native_obj = JSObjectMake(ctx, std::ptr::null_mut(), std::ptr::null_mut());
    let funcs: &[(&str, usize)] = &[
        ("log", FN_LOG),
        ("now", FN_NOW),
        ("readAsset", FN_READ_ASSET),
        ("fetchStart", FN_FETCH_START),
        ("decodeImageStart", FN_DECODE_IMAGE_START),
        ("uploadGeometry", FN_UPLOAD_GEOM),
        ("uploadTexture", FN_UPLOAD_TEX),
        ("upsertMaterial", FN_UPSERT_MAT),
        ("renderFrame", FN_RENDER_FRAME),
        ("clearScene", FN_CLEAR_SCENE),
        ("setResTier", FN_SET_RES_TIER),
        ("setResHeight", FN_SET_RES_HEIGHT),
        ("drawHud", FN_DRAW_HUD),
        ("renderCanvas2d", FN_RENDER_CANVAS2D),
        ("gc", FN_GC),
        ("getSurfaceSize", FN_GET_SURFACE_SIZE),
    ];
    for &(name, id) in funcs {
        let f = JSObjectMake(ctx, fn_class, id as *mut c_void);
        let k = js_str(name);
        let mut exc = std::ptr::null_mut();
        JSObjectSetProperty(ctx, native_obj, k, f, 0, &mut exc);
        JSStringRelease(k);
    }
    let kn = js_str("__native");
    let mut exc = std::ptr::null_mut();
    JSObjectSetProperty(ctx, g, kn, native_obj, 0, &mut exc);
    JSStringRelease(kn);

    // Mount PocketJS HostOps at globalThis.__pocket
    let pocket_obj = JSObjectMake(ctx, std::ptr::null_mut(), std::ptr::null_mut());
    let pk_funcs: &[(&str, usize)] = &[
        ("createNode", PK_CREATE_NODE),
        ("destroyNode", PK_DESTROY_NODE),
        ("insertBefore", PK_INSERT_BEFORE),
        ("removeChild", PK_REMOVE_CHILD),
        ("setProp", PK_SET_PROP),
        ("setPropsBatch", PK_SET_PROPS_BATCH),
        ("setText", PK_SET_TEXT),
        ("measureText", PK_MEASURE_TEXT),
        ("uploadImgEntry", PK_UPLOAD_IMG_ENTRY),
        ("uploadRgba", PK_UPLOAD_RGBA),
        ("freeTexture", PK_FREE_TEXTURE),
        ("setImage", PK_SET_IMAGE),
        ("hitTest", PK_HIT_TEST),
        ("layoutOf", PK_LAYOUT_OF),
        ("setViewport", PK_SET_VIEWPORT),
        ("reset", PK_RESET),
        ("loadStyles", PK_LOAD_STYLES),
        ("setStyle", PK_SET_STYLE),
        ("setFocus", PK_SET_FOCUS),
        ("tick", PK_TICK),
        ("setActive", PK_SET_ACTIVE),
    ];
    for &(name, id) in pk_funcs {
        let f = JSObjectMake(ctx, fn_class, id as *mut c_void);
        let k = js_str(name);
        let mut exc2 = std::ptr::null_mut();
        JSObjectSetProperty(ctx, pocket_obj, k, f, 0, &mut exc2);
        JSStringRelease(k);
    }
    let kp = js_str("__pocket");
    let mut exc3 = std::ptr::null_mut();
    JSObjectSetProperty(ctx, g, kp, pocket_obj, 0, &mut exc3);
    JSStringRelease(kp);
}

// ---------------------------------------------------------------------------
// JNI Exports for dev.threert.fast.MainActivity
// ---------------------------------------------------------------------------

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeInit(
    env: *mut JNIEnv,
    thiz: jobject,
    surface: jobject,
    width: jint,
    height: jint,
    initial_game: jstring,
    auto_play: jboolean,
    res_tier: jint,
) -> jboolean {
    let win = ANativeWindow_fromSurface(env, surface);
    if win.is_null() {
        log_err("ANativeWindow_fromSurface returned null");
        return 0;
    }

    let init_tier = if res_tier > 0 { res_tier as usize } else { 2 }; // Default 720p crisp for PocketJS launcher!
    let renderer = match GlesRenderer::new(win, width, height, init_tier) {
        Ok(r) => r,
        Err(e) => {
            log_err(&format!("GlesRenderer::new failed: {}", e));
            ANativeWindow_release(win);
            return 0;
        }
    };

    let mut pocket_ui = match PocketUi::new(960.0, 540.0) {
        Ok(p) => p,
        Err(e) => {
            log_err(&format!("PocketUi::new failed: {}", e));
            ANativeWindow_release(win);
            return 0;
        }
    };
    pocket_ui.ui.set_text_measure(Some(Box::new(|text, slot, tracking, lh| unsafe {
        jni_measure_text(text, slot, tracking, lh)
    })));

    let fns = &**env;
    let host_obj = (fns.NewGlobalRef)(env, thiz);
    let cls = (fns.GetObjectClass)(env, thiz);
    let get_m = |name: &[u8], sig: &[u8]| -> jmethodID {
        (fns.GetMethodID)(env, cls, name.as_ptr() as *const c_char, sig.as_ptr() as *const c_char)
    };
    let m_measure_text = get_m(b"measureTextNative\0", b"(Ljava/lang/String;IFF)[B\0");
    let m_paint_text = get_m(b"paintTextNative\0", b"(Ljava/lang/String;IIFFFF)[B\0");
    let java = JavaCallbacks {
        host_obj,
        m_read_asset: get_m(b"readAssetBytes\0", b"(Ljava/lang/String;)[B\0"),
        m_fetch_start: get_m(b"startFetchAsync\0", b"(ILjava/lang/String;)V\0"),
        m_decode_image_start: get_m(b"startDecodeImageAsync\0", b"(I[BI)V\0"),
        m_render_hud: get_m(b"renderHudBitmap\0", b"(Ljava/lang/String;)[B\0"),
        m_render_canvas2d: get_m(b"renderCanvas2dBitmap\0", b"(IILjava/lang/String;)[B\0"),
        m_report_metrics: get_m(b"onNativeMetrics\0", b"(FFIIII)V\0"),
        _m_measure_text: m_measure_text,
        _m_paint_text: m_paint_text,
    };
    (fns.DeleteLocalRef)(env, cls);
    TEXT_JNI.with(|c| {
        c.set(Some(TextJniCtx {
            env,
            host_obj,
            m_measure: m_measure_text,
            m_paint: m_paint_text,
        }));
    });

    let mut def = JSClassDefinition::default();
    def.callAsFunction = Some(native_dispatch);
    let fn_class = JSClassCreate(&def);
    let js_ctx = JSGlobalContextCreate(std::ptr::null_mut());
    install_native_bindings(js_ctx, fn_class);

    let game_str = jstring_to_rust(env, initial_game);

    // Load runtime.js from APK assets
    let jasset = rust_to_jstring(env, "runtime.js");
    let jbytes = (fns.CallObjectMethod)(env, host_obj, java.m_read_asset, jasset);
    (fns.DeleteLocalRef)(env, jasset);
    let runtime_src = if !jbytes.is_null() {
        let v = jbytearray_to_vec(env, jbytes);
        (fns.DeleteLocalRef)(env, jbytes);
        String::from_utf8_lossy(&v).into_owned()
    } else {
        String::new()
    };

    let now = Instant::now();
    ENGINE.with(|cell| {
        *cell.borrow_mut() = Some(Engine {
            renderer: Some(renderer),
            pocket_ui: Some(pocket_ui),
            js_ctx,
            _fn_class: fn_class,
            start_time: now,
            java: Some(java),
            cur_env: env,
            draws_scratch: Vec::with_capacity(512),
            frame_count: 0,
            last_log_time: now,
            last_log_frames: 0,
            last_frame_ms: 8.0,
            slow_streak: 0,
            fast_streak: 0,
            last_draws: 0,
            last_culled: 0,
            last_tris: 0,
        });
    });

    if !runtime_src.is_empty() {
        eval_script(js_ctx, &runtime_src, "runtime.js");
        let s_game = js_str(&game_str);
        let v_game = JSValueMakeString(js_ctx, s_game);
        let v_auto = JSValueMakeBoolean(js_ctx, auto_play != 0);
        let v_w = JSValueMakeNumber(js_ctx, width as f64);
        let v_h = JSValueMakeNumber(js_ctx, height as f64);
        call_global_fn(js_ctx, "__threertBoot", &[v_game, v_auto, v_w, v_h]);
        JSStringRelease(s_game);
    } else {
        log_err("runtime.js asset missing!");
    }

    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });

    1
}

fn set_text_jni_env(env: *mut JNIEnv) {
    TEXT_JNI.with(|c| {
        if let Some(mut ctx) = c.get() {
            ctx.env = env;
            c.set(Some(ctx));
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeResize(
    env: *mut JNIEnv,
    _thiz: jobject,
    width: jint,
    height: jint,
) {
    set_text_jni_env(env);
    let mut ctx_opt = None;
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = env;
            if let Some(r) = eng.renderer.as_mut() {
                r.resize(width, height);
            }
            ctx_opt = Some(eng.js_ctx);
        }
    });
    if let Some(ctx) = ctx_opt {
        let vw = JSValueMakeNumber(ctx, width as f64);
        let vh = JSValueMakeNumber(ctx, height as f64);
        call_global_fn(ctx, "__threertResize", &[vw, vh]);
    }
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeTick(
    env: *mut JNIEnv,
    _thiz: jobject,
    vsync_ms: f64,
) {
    set_text_jni_env(env);
    let mut ctx_opt = None;
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = env;
            ctx_opt = Some(eng.js_ctx);
        }
    });
    if let Some(ctx) = ctx_opt {
        let vt = JSValueMakeNumber(ctx, vsync_ms);
        call_global_fn(ctx, "__threertTick", &[vt]);
    }
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeResolveFetch(
    env: *mut JNIEnv,
    _thiz: jobject,
    req_id: jint,
    status: jint,
    content_type: jstring,
    body: jbyteArray,
    error_msg: jstring,
) {
    set_text_jni_env(env);
    let ct = jstring_to_rust(env, content_type);
    let err = jstring_to_rust(env, error_msg);
    let bytes = jbytearray_to_vec(env, body);
    let mut ctx_opt = None;
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = env;
            ctx_opt = Some(eng.js_ctx);
        }
    });
    if let Some(ctx) = ctx_opt {
        let vid = JSValueMakeNumber(ctx, req_id as f64);
        let vst = JSValueMakeNumber(ctx, status as f64);
        let s_ct = js_str(&ct);
        let vct = JSValueMakeString(ctx, s_ct);
        let vbody = bytes_to_js_uint8array(ctx, &bytes);
        let s_err = js_str(&err);
        let verr = JSValueMakeString(ctx, s_err);
        call_global_fn(ctx, "__threertResolveFetch", &[vid, vst, vct, vbody, verr]);
        JSStringRelease(s_ct);
        JSStringRelease(s_err);
    }
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeResolveImage(
    env: *mut JNIEnv,
    _thiz: jobject,
    req_id: jint,
    width: jint,
    height: jint,
    rgba: jbyteArray,
) {
    set_text_jni_env(env);
    let bytes = jbytearray_to_vec(env, rgba);
    let mut ctx_opt = None;
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = env;
            ctx_opt = Some(eng.js_ctx);
        }
    });
    if let Some(ctx) = ctx_opt {
        let vid = JSValueMakeNumber(ctx, req_id as f64);
        let vw = JSValueMakeNumber(ctx, width as f64);
        let vh = JSValueMakeNumber(ctx, height as f64);
        let vrgba = bytes_to_js_uint8array(ctx, &bytes);
        call_global_fn(ctx, "__threertResolveImage", &[vid, vw, vh, vrgba]);
    }
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeInputEvent(
    env: *mut JNIEnv,
    _thiz: jobject,
    json: jstring,
) {
    set_text_jni_env(env);
    let payload = jstring_to_rust(env, json);
    let mut ctx_opt = None;
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = env;
            ctx_opt = Some(eng.js_ctx);
        }
    });
    if let Some(ctx) = ctx_opt {
        let s = js_str(&payload);
        let v = JSValueMakeString(ctx, s);
        call_global_fn(ctx, "__threertInput", &[v]);
        JSStringRelease(s);
    }
    ENGINE.with(|cell| {
        if let Some(eng) = cell.borrow_mut().as_mut() {
            eng.cur_env = std::ptr::null_mut();
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn Java_dev_threert_fast_MainActivity_nativeDestroy(
    env: *mut JNIEnv,
    _thiz: jobject,
) {
    TEXT_JNI.with(|c| c.set(None));
    ENGINE.with(|cell| {
        if let Some(mut eng) = cell.borrow_mut().take() {
            if let Some(mut pui) = eng.pocket_ui.take() {
                pui.destroy();
            }
            if let Some(mut r) = eng.renderer.take() {
                r.destroy();
            }
            if !eng.js_ctx.is_null() {
                JSGlobalContextRelease(eng.js_ctx);
            }
            if let Some(java) = eng.java.take() {
                let fns = &**env;
                (fns.DeleteGlobalRef)(env, java.host_obj);
            }
        }
    });
}
