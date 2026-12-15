#![allow(non_camel_case_types, non_snake_case, non_upper_case_globals, dead_code)]

use std::ffi::{c_char, c_double, c_float, c_int, c_uint, c_void};

// ---------------------------------------------------------------------------
// Android Log + ANativeWindow
// ---------------------------------------------------------------------------
pub const ANDROID_LOG_INFO: c_int = 4;
pub const ANDROID_LOG_WARN: c_int = 5;
pub const ANDROID_LOG_ERROR: c_int = 6;

#[repr(C)]
pub struct ANativeWindow {
    _opaque: [u8; 0],
}

#[link(name = "log")]
extern "C" {
    pub fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
}

#[link(name = "android")]
extern "C" {
    pub fn ANativeWindow_fromSurface(env: *mut JNIEnv, surface: jobject) -> *mut ANativeWindow;
    pub fn ANativeWindow_release(window: *mut ANativeWindow);
    pub fn ANativeWindow_setBuffersGeometry(
        window: *mut ANativeWindow,
        width: i32,
        height: i32,
        format: i32,
    ) -> i32;
    pub fn ANativeWindow_getWidth(window: *mut ANativeWindow) -> i32;
    pub fn ANativeWindow_getHeight(window: *mut ANativeWindow) -> i32;
}

pub fn log_info(msg: &str) {
    log_prio(ANDROID_LOG_ERROR, msg);
}
pub fn log_warn(msg: &str) {
    log_prio(ANDROID_LOG_ERROR, msg);
}
pub fn log_err(msg: &str) {
    log_prio(ANDROID_LOG_ERROR, msg);
}
fn log_prio(prio: c_int, msg: &str) {
    let mut buf = Vec::with_capacity(msg.len() + 1);
    for &b in msg.as_bytes() {
        buf.push(if b == 0 { b' ' } else { b });
    }
    buf.push(0);
    unsafe {
        __android_log_write(
            prio,
            b"ThreeRTFast\0".as_ptr() as *const c_char,
            buf.as_ptr() as *const c_char,
        );
    }
}

// ---------------------------------------------------------------------------
// Exact Android NDK jni.h vtable layout
// ---------------------------------------------------------------------------
pub type jboolean = u8;
pub type jbyte = i8;
pub type jint = i32;
pub type jlong = i64;
pub type jfloat = f32;
pub type jsize = i32;
pub type jobject = *mut c_void;
pub type jclass = jobject;
pub type jstring = jobject;
pub type jbyteArray = jobject;
pub type jmethodID = *mut c_void;

#[repr(C)]
pub struct JNINativeInterface {
    pub _reserved: [*const c_void; 4],                                          // 0..3
    pub _pad4_16: [*const c_void; 13],                                          // 4..16
    pub ExceptionClear: unsafe extern "C" fn(*mut JNIEnv),                      // 17
    pub _pad18_20: [*const c_void; 3],                                          // 18..20
    pub NewGlobalRef: unsafe extern "C" fn(*mut JNIEnv, jobject) -> jobject,    // 21
    pub DeleteGlobalRef: unsafe extern "C" fn(*mut JNIEnv, jobject),            // 22
    pub DeleteLocalRef: unsafe extern "C" fn(*mut JNIEnv, jobject),             // 23
    pub _pad24_30: [*const c_void; 7],                                          // 24..30
    pub GetObjectClass: unsafe extern "C" fn(*mut JNIEnv, jobject) -> jclass,   // 31
    pub _pad32: *const c_void,                                                  // 32
    pub GetMethodID: unsafe extern "C" fn(*mut JNIEnv, jclass, *const c_char, *const c_char) -> jmethodID, // 33
    pub CallObjectMethod: unsafe extern "C" fn(*mut JNIEnv, jobject, jmethodID, ...) -> jobject, // 34
    pub _pad35_48: [*const c_void; 14],                                         // 35..48
    pub CallIntMethod: unsafe extern "C" fn(*mut JNIEnv, jobject, jmethodID, ...) -> jint, // 49
    pub _pad50_60: [*const c_void; 11],                                         // 50..60
    pub CallVoidMethod: unsafe extern "C" fn(*mut JNIEnv, jobject, jmethodID, ...), // 61
    pub _pad62_166: [*const c_void; 105],                                       // 62..166
    pub NewStringUTF: unsafe extern "C" fn(*mut JNIEnv, *const c_char) -> jstring, // 167
    pub GetStringUTFLength: unsafe extern "C" fn(*mut JNIEnv, jstring) -> jsize,   // 168
    pub GetStringUTFChars: unsafe extern "C" fn(*mut JNIEnv, jstring, *mut jboolean) -> *const c_char, // 169
    pub ReleaseStringUTFChars: unsafe extern "C" fn(*mut JNIEnv, jstring, *const c_char), // 170
    pub GetArrayLength: unsafe extern "C" fn(*mut JNIEnv, jobject) -> jsize,    // 171
    pub _pad172_175: [*const c_void; 4],                                        // 172..175
    pub NewByteArray: unsafe extern "C" fn(*mut JNIEnv, jsize) -> jbyteArray,   // 176
    pub _pad177_199: [*const c_void; 23],                                       // 177..199
    pub GetByteArrayRegion: unsafe extern "C" fn(*mut JNIEnv, jbyteArray, jsize, jsize, *mut jbyte), // 200
    pub _pad201_207: [*const c_void; 7],                                        // 201..207
    pub SetByteArrayRegion: unsafe extern "C" fn(*mut JNIEnv, jbyteArray, jsize, jsize, *const jbyte), // 208
    pub _pad209_227: [*const c_void; 19],                                       // 209..227
    pub ExceptionCheck: unsafe extern "C" fn(*mut JNIEnv) -> jboolean,          // 228
}

pub type JNIEnv = *const JNINativeInterface;

pub unsafe fn jstring_to_rust(env: *mut JNIEnv, s: jstring) -> String {
    if s.is_null() {
        return String::new();
    }
    let fns = &**env;
    let ptr = (fns.GetStringUTFChars)(env, s, std::ptr::null_mut());
    if ptr.is_null() {
        return String::new();
    }
    let out = std::ffi::CStr::from_ptr(ptr).to_string_lossy().into_owned();
    (fns.ReleaseStringUTFChars)(env, s, ptr);
    out
}

pub unsafe fn rust_to_jstring(env: *mut JNIEnv, s: &str) -> jstring {
    let mut buf = Vec::with_capacity(s.len() + 1);
    for &b in s.as_bytes() {
        buf.push(if b == 0 { b' ' } else { b });
    }
    buf.push(0);
    let fns = &**env;
    (fns.NewStringUTF)(env, buf.as_ptr() as *const c_char)
}

pub unsafe fn jbytearray_to_vec(env: *mut JNIEnv, arr: jbyteArray) -> Vec<u8> {
    if arr.is_null() {
        return Vec::new();
    }
    let fns = &**env;
    let len = (fns.GetArrayLength)(env, arr);
    if len <= 0 {
        return Vec::new();
    }
    let mut out = vec![0u8; len as usize];
    (fns.GetByteArrayRegion)(env, arr, 0, len, out.as_mut_ptr() as *mut jbyte);
    out
}

pub unsafe fn vec_to_jbytearray(env: *mut JNIEnv, bytes: &[u8]) -> jbyteArray {
    let fns = &**env;
    let arr = (fns.NewByteArray)(env, bytes.len() as jsize);
    if !arr.is_null() && !bytes.is_empty() {
        (fns.SetByteArrayRegion)(env, arr, 0, bytes.len() as jsize, bytes.as_ptr() as *const jbyte);
    }
    arr
}

// ---------------------------------------------------------------------------
// EGL 1.4
// ---------------------------------------------------------------------------
pub type EGLDisplay = *mut c_void;
pub type EGLConfig = *mut c_void;
pub type EGLSurface = *mut c_void;
pub type EGLContext = *mut c_void;
pub type EGLint = i32;
pub type EGLBoolean = c_uint;

pub const EGL_NONE: EGLint = 0x3038;
pub const EGL_DEFAULT_DISPLAY: *mut c_void = std::ptr::null_mut();
pub const EGL_NO_DISPLAY: EGLDisplay = std::ptr::null_mut();
pub const EGL_NO_SURFACE: EGLSurface = std::ptr::null_mut();
pub const EGL_NO_CONTEXT: EGLContext = std::ptr::null_mut();
pub const EGL_RED_SIZE: EGLint = 0x3024;
pub const EGL_GREEN_SIZE: EGLint = 0x3023;
pub const EGL_BLUE_SIZE: EGLint = 0x3022;
pub const EGL_ALPHA_SIZE: EGLint = 0x3021;
pub const EGL_DEPTH_SIZE: EGLint = 0x3025;
pub const EGL_SURFACE_TYPE: EGLint = 0x3033;
pub const EGL_WINDOW_BIT: EGLint = 0x0004;
pub const EGL_RENDERABLE_TYPE: EGLint = 0x3040;
pub const EGL_OPENGL_ES3_BIT: EGLint = 0x0040;
pub const EGL_CONTEXT_CLIENT_VERSION: EGLint = 0x3098;
pub const EGL_CONTEXT_OPENGL_NO_ERROR_KHR: EGLint = 0x31B3;
pub const EGL_WIDTH: EGLint = 0x3057;
pub const EGL_HEIGHT: EGLint = 0x3056;

#[link(name = "EGL")]
extern "C" {
    pub fn eglGetDisplay(display_id: *mut c_void) -> EGLDisplay;
    pub fn eglInitialize(dpy: EGLDisplay, major: *mut EGLint, minor: *mut EGLint) -> EGLBoolean;
    pub fn eglChooseConfig(
        dpy: EGLDisplay,
        attrib_list: *const EGLint,
        configs: *mut EGLConfig,
        config_size: EGLint,
        num_config: *mut EGLint,
    ) -> EGLBoolean;
    pub fn eglCreateWindowSurface(
        dpy: EGLDisplay,
        config: EGLConfig,
        win: *mut ANativeWindow,
        attrib_list: *const EGLint,
    ) -> EGLSurface;
    pub fn eglCreateContext(
        dpy: EGLDisplay,
        config: EGLConfig,
        share_context: EGLContext,
        attrib_list: *const EGLint,
    ) -> EGLContext;
    pub fn eglMakeCurrent(
        dpy: EGLDisplay,
        draw: EGLSurface,
        read: EGLSurface,
        ctx: EGLContext,
    ) -> EGLBoolean;
    pub fn eglSwapBuffers(dpy: EGLDisplay, surface: EGLSurface) -> EGLBoolean;
    pub fn eglSwapInterval(dpy: EGLDisplay, interval: EGLint) -> EGLBoolean;
    pub fn eglDestroySurface(dpy: EGLDisplay, surface: EGLSurface) -> EGLBoolean;
    pub fn eglDestroyContext(dpy: EGLDisplay, ctx: EGLContext) -> EGLBoolean;
    pub fn eglTerminate(dpy: EGLDisplay) -> EGLBoolean;
    pub fn eglQuerySurface(
        dpy: EGLDisplay,
        surface: EGLSurface,
        attribute: EGLint,
        value: *mut EGLint,
    ) -> EGLBoolean;
    pub fn eglGetError() -> EGLint;
}

// ---------------------------------------------------------------------------
// OpenGL ES 3.2
// ---------------------------------------------------------------------------
pub type GLenum = c_uint;
pub type GLboolean = u8;
pub type GLbitfield = c_uint;
pub type GLint = c_int;
pub type GLuint = c_uint;
pub type GLsizei = c_int;
pub type GLfloat = c_float;
pub type GLsizeiptr = isize;
pub type GLintptr = isize;
pub type GLchar = c_char;

pub const GL_FALSE: GLboolean = 0;
pub const GL_TRUE: GLboolean = 1;
pub const GL_DEPTH_BUFFER_BIT: GLbitfield = 0x00000100;
pub const GL_COLOR_BUFFER_BIT: GLbitfield = 0x00004000;
pub const GL_POINTS: GLenum = 0x0000;
pub const GL_LINES: GLenum = 0x0001;
pub const GL_LINE_STRIP: GLenum = 0x0003;
pub const GL_TRIANGLES: GLenum = 0x0004;
pub const GL_ZERO: GLenum = 0;
pub const GL_ONE: GLenum = 1;
pub const GL_SRC_ALPHA: GLenum = 0x0302;
pub const GL_ONE_MINUS_SRC_ALPHA: GLenum = 0x0303;
pub const GL_DST_COLOR: GLenum = 0x0306;
pub const GL_FRONT: GLenum = 0x0404;
pub const GL_BACK: GLenum = 0x0405;
pub const GL_CULL_FACE: GLenum = 0x0B44;
pub const GL_DEPTH_TEST: GLenum = 0x0B71;
pub const GL_BLEND: GLenum = 0x0BE2;
pub const GL_SCISSOR_TEST: GLenum = 0x0C11;
pub const GL_LEQUAL: GLenum = 0x0203;
pub const GL_LESS: GLenum = 0x0201;
pub const GL_UNSIGNED_BYTE: GLenum = 0x1401;
pub const GL_UNSIGNED_SHORT: GLenum = 0x1403;
pub const GL_UNSIGNED_INT: GLenum = 0x1405;
pub const GL_FLOAT: GLenum = 0x1406;
pub const GL_RGBA: GLenum = 0x1908;
pub const GL_RGBA8: GLenum = 0x8058;
pub const GL_TEXTURE_2D: GLenum = 0x0DE1;
pub const GL_TEXTURE0: GLenum = 0x84C0;
pub const GL_TEXTURE1: GLenum = 0x84C1;
pub const GL_TEXTURE2: GLenum = 0x84C2;
pub const GL_TEXTURE_MAG_FILTER: GLenum = 0x2800;
pub const GL_TEXTURE_MIN_FILTER: GLenum = 0x2801;
pub const GL_TEXTURE_WRAP_S: GLenum = 0x2802;
pub const GL_TEXTURE_WRAP_T: GLenum = 0x2803;
pub const GL_NEAREST: GLint = 0x2600;
pub const GL_LINEAR: GLint = 0x2601;
pub const GL_LINEAR_MIPMAP_NEAREST: GLint = 0x2701;
pub const GL_REPEAT: GLint = 0x2901;
pub const GL_CLAMP_TO_EDGE: GLint = 0x812F;
pub const GL_MIRRORED_REPEAT: GLint = 0x8370;
pub const GL_ARRAY_BUFFER: GLenum = 0x8892;
pub const GL_ELEMENT_ARRAY_BUFFER: GLenum = 0x8893;
pub const GL_UNIFORM_BUFFER: GLenum = 0x8A11;
pub const GL_STATIC_DRAW: GLenum = 0x88E4;
pub const GL_DYNAMIC_DRAW: GLenum = 0x88E8;
pub const GL_STREAM_DRAW: GLenum = 0x88E0;
pub const GL_FRAGMENT_SHADER: GLenum = 0x8B30;
pub const GL_VERTEX_SHADER: GLenum = 0x8B31;
pub const GL_COMPILE_STATUS: GLenum = 0x8B81;
pub const GL_LINK_STATUS: GLenum = 0x8B82;
pub const GL_FRAMEBUFFER: GLenum = 0x8D40;
pub const GL_DEPTH_ATTACHMENT: GLenum = 0x8D00;
pub const GL_UNPACK_ALIGNMENT: GLenum = 0x0CF5;
pub const GL_INVALID_INDEX: GLuint = 0xFFFF_FFFF;
pub const GL_POLYGON_OFFSET_FILL: GLenum = 0x8037;

#[link(name = "GLESv3")]
extern "C" {
    pub fn glViewport(x: GLint, y: GLint, width: GLsizei, height: GLsizei);
    pub fn glScissor(x: GLint, y: GLint, width: GLsizei, height: GLsizei);
    pub fn glClearColor(r: GLfloat, g: GLfloat, b: GLfloat, a: GLfloat);
    pub fn glClear(mask: GLbitfield);
    pub fn glEnable(cap: GLenum);
    pub fn glDisable(cap: GLenum);
    pub fn glCullFace(mode: GLenum);
    pub fn glDepthFunc(func: GLenum);
    pub fn glDepthMask(flag: GLboolean);
    pub fn glBlendFunc(sfactor: GLenum, dfactor: GLenum);
    pub fn glBlendFuncSeparate(srcRGB: GLenum, dstRGB: GLenum, srcA: GLenum, dstA: GLenum);
    pub fn glPixelStorei(pname: GLenum, param: GLint);
    pub fn glInvalidateFramebuffer(target: GLenum, numAttachments: GLsizei, attachments: *const GLenum);
    pub fn glPolygonOffset(factor: GLfloat, units: GLfloat);

    pub fn glCreateShader(shader_type: GLenum) -> GLuint;
    pub fn glShaderSource(shader: GLuint, count: GLsizei, string: *const *const GLchar, length: *const GLint);
    pub fn glCompileShader(shader: GLuint);
    pub fn glGetShaderiv(shader: GLuint, pname: GLenum, params: *mut GLint);
    pub fn glGetShaderInfoLog(shader: GLuint, maxLength: GLsizei, length: *mut GLsizei, infoLog: *mut GLchar);
    pub fn glDeleteShader(shader: GLuint);

    pub fn glCreateProgram() -> GLuint;
    pub fn glAttachShader(program: GLuint, shader: GLuint);
    pub fn glLinkProgram(program: GLuint);
    pub fn glGetProgramiv(program: GLuint, pname: GLenum, params: *mut GLint);
    pub fn glGetProgramInfoLog(program: GLuint, maxLength: GLsizei, length: *mut GLsizei, infoLog: *mut GLchar);
    pub fn glDeleteProgram(program: GLuint);
    pub fn glUseProgram(program: GLuint);

    pub fn glGetUniformLocation(program: GLuint, name: *const GLchar) -> GLint;
    pub fn glGetUniformBlockIndex(program: GLuint, uniformBlockName: *const GLchar) -> GLuint;
    pub fn glUniformBlockBinding(program: GLuint, uniformBlockIndex: GLuint, uniformBlockBinding: GLuint);
    pub fn glBindBufferBase(target: GLenum, index: GLuint, buffer: GLuint);

    pub fn glUniform1i(loc: GLint, v0: GLint);
    pub fn glUniform1f(loc: GLint, v0: GLfloat);
    pub fn glUniform2f(loc: GLint, v0: GLfloat, v1: GLfloat);
    pub fn glUniform3f(loc: GLint, v0: GLfloat, v1: GLfloat, v2: GLfloat);
    pub fn glUniform4f(loc: GLint, v0: GLfloat, v1: GLfloat, v2: GLfloat, v3: GLfloat);
    pub fn glUniformMatrix4fv(loc: GLint, count: GLsizei, transpose: GLboolean, value: *const GLfloat);

    pub fn glGenVertexArrays(n: GLsizei, arrays: *mut GLuint);
    pub fn glDeleteVertexArrays(n: GLsizei, arrays: *const GLuint);
    pub fn glBindVertexArray(array: GLuint);

    pub fn glGenBuffers(n: GLsizei, buffers: *mut GLuint);
    pub fn glDeleteBuffers(n: GLsizei, buffers: *const GLuint);
    pub fn glBindBuffer(target: GLenum, buffer: GLuint);
    pub fn glBufferData(target: GLenum, size: GLsizeiptr, data: *const c_void, usage: GLenum);
    pub fn glBufferSubData(target: GLenum, offset: GLintptr, size: GLsizeiptr, data: *const c_void);

    pub fn glEnableVertexAttribArray(index: GLuint);
    pub fn glDisableVertexAttribArray(index: GLuint);
    pub fn glVertexAttribPointer(
        index: GLuint,
        size: GLint,
        ty: GLenum,
        normalized: GLboolean,
        stride: GLsizei,
        pointer: *const c_void,
    );
    pub fn glVertexAttribDivisor(index: GLuint, divisor: GLuint);
    pub fn glVertexAttrib4f(index: GLuint, x: GLfloat, y: GLfloat, z: GLfloat, w: GLfloat);

    pub fn glGenTextures(n: GLsizei, textures: *mut GLuint);
    pub fn glDeleteTextures(n: GLsizei, textures: *const GLuint);
    pub fn glActiveTexture(texture: GLenum);
    pub fn glBindTexture(target: GLenum, texture: GLuint);
    pub fn glTexParameteri(target: GLenum, pname: GLenum, param: GLint);
    pub fn glTexImage2D(
        target: GLenum,
        level: GLint,
        internalformat: GLint,
        width: GLsizei,
        height: GLsizei,
        border: GLint,
        format: GLenum,
        ty: GLenum,
        pixels: *const c_void,
    );
    pub fn glTexSubImage2D(
        target: GLenum,
        level: GLint,
        xoffset: GLint,
        yoffset: GLint,
        width: GLsizei,
        height: GLsizei,
        format: GLenum,
        ty: GLenum,
        pixels: *const c_void,
    );
    pub fn glGenerateMipmap(target: GLenum);

    pub fn glDrawArrays(mode: GLenum, first: GLint, count: GLsizei);
    pub fn glDrawArraysInstanced(mode: GLenum, first: GLint, count: GLsizei, instancecount: GLsizei);
    pub fn glDrawElements(mode: GLenum, count: GLsizei, ty: GLenum, indices: *const c_void);
    pub fn glDrawElementsInstanced(
        mode: GLenum,
        count: GLsizei,
        ty: GLenum,
        indices: *const c_void,
        instancecount: GLsizei,
    );
}

// ---------------------------------------------------------------------------
// JavaScriptCore C API (exact 60 symbols exported by libjsc.so)
// ---------------------------------------------------------------------------
pub type JSContextRef = *mut c_void;
pub type JSGlobalContextRef = *mut c_void;
pub type JSStringRef = *mut c_void;
pub type JSValueRef = *mut c_void;
pub type JSObjectRef = *mut c_void;
pub type JSClassRef = *mut c_void;
pub type JSPropertyAttributes = c_uint;
pub type JSTypedArrayType = c_uint;
pub type JSType = c_uint;

pub const kJSTypeUndefined: JSType = 0;
pub const kJSTypeNull: JSType = 1;
pub const kJSTypeBoolean: JSType = 2;
pub const kJSTypeNumber: JSType = 3;
pub const kJSTypeString: JSType = 4;
pub const kJSTypeObject: JSType = 5;

pub const kJSTypedArrayTypeInt8Array: JSTypedArrayType = 0;
pub const kJSTypedArrayTypeInt16Array: JSTypedArrayType = 1;
pub const kJSTypedArrayTypeInt32Array: JSTypedArrayType = 2;
pub const kJSTypedArrayTypeUint8Array: JSTypedArrayType = 3;
pub const kJSTypedArrayTypeUint8ClampedArray: JSTypedArrayType = 4;
pub const kJSTypedArrayTypeUint16Array: JSTypedArrayType = 5;
pub const kJSTypedArrayTypeUint32Array: JSTypedArrayType = 6;
pub const kJSTypedArrayTypeFloat32Array: JSTypedArrayType = 7;
pub const kJSTypedArrayTypeFloat64Array: JSTypedArrayType = 8;
pub const kJSTypedArrayTypeArrayBuffer: JSTypedArrayType = 9;
pub const kJSTypedArrayTypeNone: JSTypedArrayType = 10;

pub type JSObjectCallAsFunctionCallback = unsafe extern "C" fn(
    ctx: JSContextRef,
    function: JSObjectRef,
    thisObject: JSObjectRef,
    argumentCount: usize,
    arguments: *const JSValueRef,
    exception: *mut JSValueRef,
) -> JSValueRef;

pub type JSTypedArrayBytesDeallocator = unsafe extern "C" fn(bytes: *mut c_void, deallocatorContext: *mut c_void);

#[repr(C)]
pub struct JSClassDefinition {
    pub version: c_int,
    pub attributes: c_uint,
    pub className: *const c_char,
    pub parentClass: JSClassRef,
    pub staticValues: *const c_void,
    pub staticFunctions: *const c_void,
    pub initialize: *const c_void,
    pub finalize: *const c_void,
    pub hasProperty: *const c_void,
    pub getProperty: *const c_void,
    pub setProperty: *const c_void,
    pub deleteProperty: *const c_void,
    pub getPropertyNames: *const c_void,
    pub callAsFunction: Option<JSObjectCallAsFunctionCallback>,
    pub callAsConstructor: *const c_void,
    pub hasInstance: *const c_void,
    pub convertToType: *const c_void,
}

impl Default for JSClassDefinition {
    fn default() -> Self {
        Self {
            version: 0,
            attributes: 0,
            className: b"NativeFn\0".as_ptr() as *const c_char,
            parentClass: std::ptr::null_mut(),
            staticValues: std::ptr::null(),
            staticFunctions: std::ptr::null(),
            initialize: std::ptr::null(),
            finalize: std::ptr::null(),
            hasProperty: std::ptr::null(),
            getProperty: std::ptr::null(),
            setProperty: std::ptr::null(),
            deleteProperty: std::ptr::null(),
            getPropertyNames: std::ptr::null(),
            callAsFunction: None,
            callAsConstructor: std::ptr::null(),
            hasInstance: std::ptr::null(),
            convertToType: std::ptr::null(),
        }
    }
}

#[link(name = "jsc")]
extern "C" {
    pub fn JSClassCreate(definition: *const JSClassDefinition) -> JSClassRef;
    pub fn JSGlobalContextCreate(globalObjectClass: JSClassRef) -> JSGlobalContextRef;
    pub fn JSGlobalContextRelease(ctx: JSGlobalContextRef);
    pub fn JSContextGetGlobalObject(ctx: JSContextRef) -> JSObjectRef;
    pub fn JSEvaluateScript(
        ctx: JSContextRef,
        script: JSStringRef,
        thisObject: JSObjectRef,
        sourceURL: JSStringRef,
        startingLineNumber: c_int,
        exception: *mut JSValueRef,
    ) -> JSValueRef;

    pub fn JSStringCreateWithUTF8CString(string: *const c_char) -> JSStringRef;
    pub fn JSStringGetLength(string: JSStringRef) -> usize;
    pub fn JSStringGetCharactersPtr(string: JSStringRef) -> *const u16;
    pub fn JSStringRelease(string: JSStringRef);

    pub fn JSValueGetType(ctx: JSContextRef, value: JSValueRef) -> JSType;
    pub fn JSValueMakeUndefined(ctx: JSContextRef) -> JSValueRef;
    pub fn JSValueMakeNull(ctx: JSContextRef) -> JSValueRef;
    pub fn JSValueMakeBoolean(ctx: JSContextRef, boolean: bool) -> JSValueRef;
    pub fn JSValueMakeNumber(ctx: JSContextRef, number: c_double) -> JSValueRef;
    pub fn JSValueMakeString(ctx: JSContextRef, string: JSStringRef) -> JSValueRef;
    pub fn JSValueMakeFromJSONString(ctx: JSContextRef, string: JSStringRef) -> JSValueRef;
    pub fn JSValueCreateJSONString(ctx: JSContextRef, value: JSValueRef, indent: c_uint, exception: *mut JSValueRef) -> JSStringRef;

    pub fn JSValueIsUndefined(ctx: JSContextRef, value: JSValueRef) -> bool;
    pub fn JSValueIsNull(ctx: JSContextRef, value: JSValueRef) -> bool;
    pub fn JSValueIsObject(ctx: JSContextRef, value: JSValueRef) -> bool;

    pub fn JSValueToBoolean(ctx: JSContextRef, value: JSValueRef) -> bool;
    pub fn JSValueToNumber(ctx: JSContextRef, value: JSValueRef, exception: *mut JSValueRef) -> c_double;
    pub fn JSValueToStringCopy(ctx: JSContextRef, value: JSValueRef, exception: *mut JSValueRef) -> JSStringRef;
    pub fn JSValueToObject(ctx: JSContextRef, value: JSValueRef, exception: *mut JSValueRef) -> JSObjectRef;

    pub fn JSObjectMake(ctx: JSContextRef, jsClass: JSClassRef, data: *mut c_void) -> JSObjectRef;
    pub fn JSObjectGetPrivate(object: JSObjectRef) -> *mut c_void;
    pub fn JSObjectSetProperty(
        ctx: JSContextRef,
        object: JSObjectRef,
        propertyName: JSStringRef,
        value: JSValueRef,
        attributes: JSPropertyAttributes,
        exception: *mut JSValueRef,
    );
    pub fn JSObjectGetProperty(
        ctx: JSContextRef,
        object: JSObjectRef,
        propertyName: JSStringRef,
        exception: *mut JSValueRef,
    ) -> JSValueRef;
    pub fn JSObjectCallAsFunction(
        ctx: JSContextRef,
        object: JSObjectRef,
        thisObject: JSObjectRef,
        argumentCount: usize,
        arguments: *const JSValueRef,
        exception: *mut JSValueRef,
    ) -> JSValueRef;

    pub fn JSValueGetTypedArrayType(ctx: JSContextRef, value: JSValueRef, exception: *mut JSValueRef) -> JSTypedArrayType;
    pub fn JSObjectMakeTypedArray(
        ctx: JSContextRef,
        arrayType: JSTypedArrayType,
        length: usize,
        exception: *mut JSValueRef,
    ) -> JSObjectRef;
    pub fn JSObjectMakeArrayBufferWithBytesNoCopy(
        ctx: JSContextRef,
        bytes: *mut c_void,
        byteLength: usize,
        bytesDeallocator: Option<JSTypedArrayBytesDeallocator>,
        deallocatorContext: *mut c_void,
        exception: *mut JSValueRef,
    ) -> JSObjectRef;
    pub fn JSObjectGetTypedArrayBytesPtr(ctx: JSContextRef, object: JSObjectRef, exception: *mut JSValueRef) -> *mut c_void;
    pub fn JSObjectGetTypedArrayByteLength(ctx: JSContextRef, object: JSObjectRef, exception: *mut JSValueRef) -> usize;
    pub fn JSObjectGetTypedArrayByteOffset(ctx: JSContextRef, object: JSObjectRef, exception: *mut JSValueRef) -> usize;
    pub fn JSObjectGetArrayBufferBytesPtr(ctx: JSContextRef, object: JSObjectRef, exception: *mut JSValueRef) -> *mut c_void;
    pub fn JSObjectGetArrayBufferByteLength(ctx: JSContextRef, object: JSObjectRef, exception: *mut JSValueRef) -> usize;

    pub fn JSValueProtect(ctx: JSContextRef, value: JSValueRef);
    pub fn JSValueUnprotect(ctx: JSContextRef, value: JSValueRef);
    pub fn JSGarbageCollect(ctx: JSContextRef);
}
