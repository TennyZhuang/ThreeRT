//! Native PocketJS UI host + GLES3 DrawList compositor.
//!
//! Runs `pocketjs_core::Ui` (taffy flexbox layout, retained tree, styles, hit-testing)
//! and renders its `pocket_render::DrawList` directly onto the active GLES3 framebuffer
//! in a single lightweight pass (< 0.3 ms) with zero WebView overhead.
//! Native text measurement & glyph rasterization delegate to Android TextPaint/StaticLayout
//! with Rust-side LRU caches so repeated/idle UI frames cost zero JNI calls.

use std::collections::HashMap;
use std::ffi::c_void;

use pocket_drivers::DamageRect;
use pocket_render::record::{Record, TextRun};
use pocket_render::DrawOps;
use pocket_spec as spec;
use pocketjs_core::Ui;

use crate::ffi::*;

const VS_POCKET_UI: &str = r#"#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec2 aUv;
layout(location=2) in vec4 aColor;

uniform vec2 uViewport;

out mediump vec2 vUv;
out mediump vec4 vColor;

void main() {
    vec2 ndc = vec2(
        (aPos.x / uViewport.x) * 2.0 - 1.0,
        1.0 - (aPos.y / uViewport.y) * 2.0
    );
    gl_Position = vec4(ndc, 0.0, 1.0);
    vUv = aUv;
    vColor = aColor;
}
"#;

const FS_POCKET_UI: &str = r#"#version 300 es
precision mediump float;
in mediump vec2 vUv;
in mediump vec4 vColor;

uniform sampler2D uTex;
uniform float uUseTex;

out vec4 fragColor;

void main() {
    vec4 c = vColor;
    if (uUseTex > 0.5) {
        c *= texture(uTex, vUv);
    }
    if (c.a < 0.004) discard;
    fragColor = c;
}
"#;

#[derive(Clone, Copy, PartialEq, Eq)]
struct UiBatch {
    tex_gl: GLuint,
    use_tex: bool,
    clip: DamageRect,
    first_vert: i32,
    vert_count: i32,
}

#[derive(Hash, PartialEq, Eq, Clone)]
struct TextCacheKey {
    slot: u8,
    align: u8,
    box_w_q: i32,
    line_h_q: i32,
    track_q: i32,
    scale_q: i32,
    text: String,
}

struct CachedTextTex {
    tex_gl: GLuint,
    w_px: i32,
    h_px: i32,
    last_used: u64,
}

struct CachedImgTex {
    tex_gl: GLuint,
    rev: u64,
}

pub type PaintTextFn<'a> = &'a mut dyn FnMut(&str, u8, u8, f32, f32, f32, f32) -> Option<(i32, i32, Vec<u8>)>;

pub struct PocketUi {
    pub ui: Ui,
    logical_w: f32,
    logical_h: f32,
    root_children: Vec<i32>,

    prog: GLuint,
    u_viewport: GLint,
    u_tex: GLint,
    u_use_tex: GLint,
    vao: GLuint,
    vbo: GLuint,
    vbo_cap: usize,

    img_tex: HashMap<i32, CachedImgTex>,
    text_tex: HashMap<TextCacheKey, CachedTextTex>,
    frame_seq: u64,

    // Cached compiled GPU vertex stream + batches for idle-frame zero-rebuild draw!
    pub dirty: bool,
    last_dl_hash: u64,
    last_scale_q: i32,
    verts: Vec<f32>, // 8 floats/vert: x, y, u, v, r, g, b, a
    batches: Vec<UiBatch>,
}

impl PocketUi {
    pub unsafe fn new(logical_w: f32, logical_h: f32) -> Result<Self, String> {
        let prog = compile_ui_program(VS_POCKET_UI, FS_POCKET_UI)?;
        let u_viewport = glGetUniformLocation(prog, b"uViewport\0".as_ptr() as *const GLchar);
        let u_tex = glGetUniformLocation(prog, b"uTex\0".as_ptr() as *const GLchar);
        let u_use_tex = glGetUniformLocation(prog, b"uUseTex\0".as_ptr() as *const GLchar);

        let mut vao = 0;
        let mut vbo = 0;
        glGenVertexArrays(1, &mut vao);
        glGenBuffers(1, &mut vbo);
        glBindVertexArray(vao);
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        let init_cap = 16384 * 8 * 4;
        glBufferData(GL_ARRAY_BUFFER, init_cap as GLsizeiptr, std::ptr::null(), GL_DYNAMIC_DRAW);
        let stride = (8 * 4) as GLsizei;
        glEnableVertexAttribArray(0);
        glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, stride, 0 as *const c_void);
        glEnableVertexAttribArray(1);
        glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, stride, (2 * 4) as *const c_void);
        glEnableVertexAttribArray(2);
        glVertexAttribPointer(2, 4, GL_FLOAT, GL_FALSE, stride, (4 * 4) as *const c_void);
        glBindVertexArray(0);

        let mut ui = Ui::new();
        ui.set_viewport(logical_w, logical_h);

        Ok(Self {
            ui,
            logical_w,
            logical_h,
            root_children: Vec::new(),
            prog,
            u_viewport,
            u_tex,
            u_use_tex,
            vao,
            vbo,
            vbo_cap: init_cap,
            img_tex: HashMap::new(),
            text_tex: HashMap::new(),
            frame_seq: 0,
            dirty: true,
            last_dl_hash: 0,
            last_scale_q: 0,
            verts: Vec::with_capacity(4096),
            batches: Vec::with_capacity(64),
        })
    }

    pub fn set_viewport(&mut self, w: f32, h: f32) {
        let w = w.clamp(64.0, 4096.0);
        let h = h.clamp(64.0, 4096.0);
        self.logical_w = w;
        self.logical_h = h;
        self.ui.set_viewport(w, h);
        self.last_dl_hash = 0;
        self.dirty = true;
    }

    pub fn track_root_child(&mut self, parent: i32, child: i32) {
        if parent == spec::ROOT_ID && !self.root_children.contains(&child) {
            self.root_children.push(child);
        }
    }

    pub unsafe fn reset_tree(&mut self) {
        let kids = std::mem::take(&mut self.root_children);
        for id in kids {
            self.ui.destroy_node(id);
        }
        // Free cached GL image textures whose handles may be reused/released
        for (_, t) in self.img_tex.drain() {
            glDeleteTextures(1, &t.tex_gl);
        }
        self.last_dl_hash = 0;
        self.dirty = true;
        self.verts.clear();
        self.batches.clear();
    }

    pub unsafe fn free_texture(&mut self, handle: i32) {
        self.ui.free_texture(handle);
        if let Some(t) = self.img_tex.remove(&handle) {
            glDeleteTextures(1, &t.tex_gl);
        }
        self.last_dl_hash = 0;
        self.dirty = true;
    }

    pub unsafe fn ensure_layout(&mut self) {
        // Trigger PocketJS layout if dirty by running hit_test off-screen
        let _ = self.ui.hit_test(-10000.0, -10000.0);
    }

    unsafe fn ensure_img_tex(&mut self, handle: i32) -> GLuint {
        let Some(rev) = self.ui.texture_revision(handle) else {
            return 0;
        };
        if let Some(cached) = self.img_tex.get(&handle) {
            if cached.rev == rev {
                return cached.tex_gl;
            }
        }
        let Some(view) = self.ui.texture(handle) else {
            return 0;
        };
        if view.w == 0 || view.h == 0 || view.pixels.len() < (view.w * view.h * 4) as usize {
            return 0;
        }
        let tex_gl = if let Some(existing) = self.img_tex.get(&handle) {
            existing.tex_gl
        } else {
            let mut t = 0;
            glGenTextures(1, &mut t);
            t
        };
        glBindTexture(GL_TEXTURE_2D, tex_gl);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glTexImage2D(
            GL_TEXTURE_2D,
            0,
            GL_RGBA8 as GLint,
            view.w as GLint,
            view.h as GLint,
            0,
            GL_RGBA,
            GL_UNSIGNED_BYTE,
            view.pixels.as_ptr() as *const c_void,
        );
        let filt = if view.linear { GL_LINEAR } else { GL_NEAREST };
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, filt);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, filt);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

        self.img_tex.insert(handle, CachedImgTex { tex_gl, rev });
        tex_gl
    }

    unsafe fn ensure_text_tex(
        &mut self,
        run: &TextRun<'_>,
        scale: f32,
        paint_text: PaintTextFn<'_>,
    ) -> Option<(GLuint, i32, i32)> {
        let bytes = run.text_bytes();
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if text.is_empty() {
            return None;
        }
        let box_w_q = if run.box_width.is_finite() { (run.box_width * 2.0).round() as i32 } else { -1 };
        let line_h_q = if run.line_height.is_finite() { (run.line_height * 2.0).round() as i32 } else { -1 };
        let track_q = (run.tracking * 4.0).round() as i32;
        let scale_q = (scale * 16.0).round() as i32;
        let key = TextCacheKey {
            slot: run.slot,
            align: run.align,
            box_w_q,
            line_h_q,
            track_q,
            scale_q,
            text: text.clone(),
        };
        self.frame_seq += 1;
        if let Some(entry) = self.text_tex.get_mut(&key) {
            entry.last_used = self.frame_seq;
            return Some((entry.tex_gl, entry.w_px, entry.h_px));
        }

        // Evict oldest text textures if cache grows large
        if self.text_tex.len() >= 384 {
            let mut entries: Vec<(TextCacheKey, u64)> =
                self.text_tex.iter().map(|(k, v)| (k.clone(), v.last_used)).collect();
            entries.sort_by_key(|e| e.1);
            for (old_k, _) in entries.into_iter().take(128) {
                if let Some(removed) = self.text_tex.remove(&old_k) {
                    glDeleteTextures(1, &removed.tex_gl);
                }
            }
        }

        let (w_px, h_px, rgba) = paint_text(
            &text,
            run.slot,
            run.align,
            run.box_width,
            run.line_height,
            run.tracking,
            scale,
        )?;
        if w_px <= 0 || h_px <= 0 || rgba.len() < (w_px * h_px * 4) as usize {
            return None;
        }
        let mut tex_gl = 0;
        glGenTextures(1, &mut tex_gl);
        glBindTexture(GL_TEXTURE_2D, tex_gl);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glTexImage2D(
            GL_TEXTURE_2D,
            0,
            GL_RGBA8 as GLint,
            w_px,
            h_px,
            0,
            GL_RGBA,
            GL_UNSIGNED_BYTE,
            rgba.as_ptr() as *const c_void,
        );
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);

        self.text_tex.insert(
            key,
            CachedTextTex {
                tex_gl,
                w_px,
                h_px,
                last_used: self.frame_seq,
            },
        );
        Some((tex_gl, w_px, h_px))
    }

    pub unsafe fn render(&mut self, render_w: i32, render_h: i32, paint_text: PaintTextFn<'_>) {
        if render_w <= 0 || render_h <= 0 || self.root_children.is_empty() {
            return;
        }
        let scale_x = render_w as f32 / self.logical_w.max(1.0);
        let scale_y = render_h as f32 / self.logical_h.max(1.0);
        let text_scale = scale_x.max(scale_y).clamp(1.0, 2.5);
        let scale_q = (text_scale * 16.0).round() as i32;

        // FAST PATH: skip pocketjs-core DrawList generation completely when UI tree wasn't mutated!
        // Saves 12-15ms/frame of CPU rounded-box/shadow tessellation and replays cached GPU VBO in < 0.15ms!
        let need_rebuild = self.dirty || scale_q != self.last_scale_q || self.batches.is_empty();
        if need_rebuild {
            self.dirty = false;
            let words: Vec<u32> = {
                let dl = self.ui.draw();
                dl.words.clone()
            };
            if words.is_empty() {
                self.batches.clear();
                self.verts.clear();
                return;
            }

            let mut h: u64 = 14695981039346656037u64;
            for &w in &words {
                h ^= w as u64;
                h = h.wrapping_mul(1099511628211u64);
            }
            for (&handle, cached) in &self.img_tex {
                if let Some(rev) = self.ui.texture_revision(handle) {
                    if rev != cached.rev {
                        h = 0;
                        break;
                    }
                }
            }

            if h == 0 || h != self.last_dl_hash || scale_q != self.last_scale_q {
            self.verts.clear();
            self.batches.clear();

            let vp = DamageRect::new(0, 0, self.logical_w.ceil() as i32, self.logical_h.ceil() as i32);
            let mut ops = DrawOps::new(&words, vp);

            while let Some(Ok(op)) = ops.next() {
                let clip = op.clip;
                if clip.x1 <= clip.x0 || clip.y1 <= clip.y0 {
                    continue;
                }
                let Ok(rec) = op.record() else { continue };
                match rec {
                    Record::Rect(r) => {
                        let c = abgr_to_rgba_f32(r.color);
                        if c[3] <= 0.001 {
                            continue;
                        }
                        self.push_quad(
                            0,
                            false,
                            clip,
                            r.x as f32,
                            r.y as f32,
                            (r.x + r.width) as f32,
                            (r.y + r.height) as f32,
                            [0.0, 0.0],
                            [1.0, 1.0],
                            [c, c, c, c],
                        );
                    }
                    Record::GradRect(g) => {
                        let corners = g.corners().clockwise();
                        let cols = [
                            abgr_to_rgba_f32(corners[0]),
                            abgr_to_rgba_f32(corners[1]),
                            abgr_to_rgba_f32(corners[2]),
                            abgr_to_rgba_f32(corners[3]),
                        ];
                        self.push_quad(
                            0,
                            false,
                            clip,
                            g.x as f32,
                            g.y as f32,
                            (g.x + g.width) as f32,
                            (g.y + g.height) as f32,
                            [0.0, 0.0],
                            [1.0, 1.0],
                            cols,
                        );
                    }
                    Record::Tri(t) => {
                        let cols = [
                            abgr_to_rgba_f32(t.colors[0]),
                            abgr_to_rgba_f32(t.colors[1]),
                            abgr_to_rgba_f32(t.colors[2]),
                        ];
                        self.push_tri(
                            0,
                            false,
                            clip,
                            [
                                [t.positions[0][0] as f32, t.positions[0][1] as f32],
                                [t.positions[1][0] as f32, t.positions[1][1] as f32],
                                [t.positions[2][0] as f32, t.positions[2][1] as f32],
                            ],
                            [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0]],
                            cols,
                        );
                    }
                    Record::TexQuad(q) => {
                        let tex_gl = self.ensure_img_tex(q.texture);
                        if tex_gl == 0 {
                            continue;
                        }
                        let c = abgr_to_rgba_f32(q.color);
                        self.push_quad(
                            tex_gl,
                            true,
                            clip,
                            q.x as f32,
                            q.y as f32,
                            (q.x + q.width) as f32,
                            (q.y + q.height) as f32,
                            q.uv0,
                            q.uv1,
                            [c, c, c, c],
                        );
                    }
                    Record::TexTri(t) => {
                        let tex_gl = self.ensure_img_tex(t.texture);
                        if tex_gl == 0 {
                            continue;
                        }
                        let c = abgr_to_rgba_f32(t.color);
                        self.push_tri(
                            tex_gl,
                            true,
                            clip,
                            [
                                [t.positions[0][0] as f32, t.positions[0][1] as f32],
                                [t.positions[1][0] as f32, t.positions[1][1] as f32],
                                [t.positions[2][0] as f32, t.positions[2][1] as f32],
                            ],
                            t.uvs,
                            [c, c, c],
                        );
                    }
                    Record::TextRun(tr) => {
                        let c = abgr_to_rgba_f32(tr.color);
                        if c[3] <= 0.001 {
                            continue;
                        }
                        if let Some((tex_gl, w_px, h_px)) = self.ensure_text_tex(&tr, text_scale, paint_text) {
                            let lw = w_px as f32 / text_scale;
                            let lh = h_px as f32 / text_scale;
                            let ox = tr.origin[0];
                            let oy = tr.origin[1];
                            if let Some([a, b, c_m, d]) = tr.linear {
                                let corners = [[0.0, 0.0], [lw, 0.0], [lw, lh], [0.0, lh]];
                                let pts: [[f32; 2]; 4] = corners.map(|[dx, dy]| [
                                    ox + a * dx + c_m * dy,
                                    oy + b * dx + d * dy,
                                ]);
                                self.push_tri(tex_gl, true, clip, [pts[0], pts[1], pts[2]], [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]], [c, c, c]);
                                self.push_tri(tex_gl, true, clip, [pts[0], pts[2], pts[3]], [[0.0, 0.0], [1.0, 1.0], [0.0, 1.0]], [c, c, c]);
                            } else {
                                // Zero-extra-drawcall legibility shadow for light HUD text (same texture + clip -> same batch!)
                                let lum = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
                                if lum > 0.55 && c[3] > 0.4 {
                                    let sc = [0.0, 0.0, 0.0, c[3] * 0.45];
                                    self.push_quad(
                                        tex_gl,
                                        true,
                                        clip,
                                        ox,
                                        oy + 1.0,
                                        ox + lw,
                                        oy + lh + 1.0,
                                        [0.0, 0.0],
                                        [1.0, 1.0],
                                        [sc, sc, sc, sc],
                                    );
                                }
                                self.push_quad(
                                    tex_gl,
                                    true,
                                    clip,
                                    ox,
                                    oy,
                                    ox + lw,
                                    oy + lh,
                                    [0.0, 0.0],
                                    [1.0, 1.0],
                                    [c, c, c, c],
                                );
                            }
                        }
                    }
                    Record::Scissor(_) | Record::ScissorPop | Record::GlyphRun(_) => {}
                }
            }

            if !self.verts.is_empty() {
                let bytes = self.verts.len() * 4;
                glBindBuffer(GL_ARRAY_BUFFER, self.vbo);
                if bytes > self.vbo_cap {
                    self.vbo_cap = (bytes * 3 / 2).max(65536);
                    glBufferData(GL_ARRAY_BUFFER, self.vbo_cap as GLsizeiptr, std::ptr::null(), GL_DYNAMIC_DRAW);
                }
                glBufferSubData(GL_ARRAY_BUFFER, 0, bytes as GLsizeiptr, self.verts.as_ptr() as *const c_void);
            }
            self.last_dl_hash = if h == 0 { 1 } else { h };
            self.last_scale_q = scale_q;
            }
        }

        if self.batches.is_empty() {
            return;
        }

        // Draw batched PocketJS UI directly onto the active framebuffer!
        glDisable(GL_DEPTH_TEST);
        glDepthMask(GL_FALSE);
        glDisable(GL_CULL_FACE);
        glDisable(GL_POLYGON_OFFSET_FILL);
        glEnable(GL_BLEND);
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        glEnable(GL_SCISSOR_TEST);

        glUseProgram(self.prog);
        glUniform2f(self.u_viewport, self.logical_w, self.logical_h);
        glUniform1i(self.u_tex, 0);
        glBindVertexArray(self.vao);
        glActiveTexture(GL_TEXTURE0);

        let mut cur_tex: GLuint = u32::MAX;
        let mut cur_use: i32 = -1;
        let mut cur_clip = DamageRect::new(-1, -1, -1, -1);

        for b in &self.batches {
            if b.clip != cur_clip {
                let sx0 = ((b.clip.x0 as f32) * scale_x).floor() as i32;
                let sx1 = ((b.clip.x1 as f32) * scale_x).ceil() as i32;
                let sy0 = ((b.clip.y0 as f32) * scale_y).floor() as i32;
                let sy1 = ((b.clip.y1 as f32) * scale_y).ceil() as i32;
                let sc_x = sx0.clamp(0, render_w);
                let sc_y = (render_h - sy1).clamp(0, render_h);
                let sc_w = (sx1 - sx0).clamp(0, render_w - sc_x);
                let sc_h = (sy1 - sy0).clamp(0, render_h - sc_y);
                glScissor(sc_x, sc_y, sc_w, sc_h);
                cur_clip = b.clip;
            }
            let want_use = if b.use_tex { 1 } else { 0 };
            if want_use != cur_use {
                glUniform1f(self.u_use_tex, if b.use_tex { 1.0 } else { 0.0 });
                cur_use = want_use;
            }
            if b.use_tex && b.tex_gl != cur_tex {
                glBindTexture(GL_TEXTURE_2D, b.tex_gl);
                cur_tex = b.tex_gl;
            }
            glDrawArrays(GL_TRIANGLES, b.first_vert, b.vert_count);
        }

        glDisable(GL_SCISSOR_TEST);
        glBindVertexArray(0);
    }

    #[allow(clippy::too_many_arguments)]
    fn push_quad(
        &mut self,
        tex_gl: GLuint,
        use_tex: bool,
        clip: DamageRect,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        uv0: [f32; 2],
        uv1: [f32; 2],
        cols: [[f32; 4]; 4], // tl, tr, br, bl
    ) {
        self.push_tri(
            tex_gl,
            use_tex,
            clip,
            [[x0, y0], [x1, y0], [x1, y1]],
            [[uv0[0], uv0[1]], [uv1[0], uv0[1]], [uv1[0], uv1[1]]],
            [cols[0], cols[1], cols[2]],
        );
        self.push_tri(
            tex_gl,
            use_tex,
            clip,
            [[x0, y0], [x1, y1], [x0, y1]],
            [[uv0[0], uv0[1]], [uv1[0], uv1[1]], [uv0[0], uv1[1]]],
            [cols[0], cols[2], cols[3]],
        );
    }

    fn push_tri(
        &mut self,
        tex_gl: GLuint,
        use_tex: bool,
        clip: DamageRect,
        pts: [[f32; 2]; 3],
        uvs: [[f32; 2]; 3],
        cols: [[f32; 4]; 3],
    ) {
        let first_vert = (self.verts.len() / 8) as i32;
        for i in 0..3 {
            self.verts.extend_from_slice(&[
                pts[i][0], pts[i][1], uvs[i][0], uvs[i][1], cols[i][0], cols[i][1], cols[i][2], cols[i][3],
            ]);
        }
        if let Some(last) = self.batches.last_mut() {
            if last.tex_gl == tex_gl && last.use_tex == use_tex && last.clip == clip {
                last.vert_count += 3;
                return;
            }
        }
        self.batches.push(UiBatch {
            tex_gl,
            use_tex,
            clip,
            first_vert,
            vert_count: 3,
        });
    }

    pub unsafe fn destroy(&mut self) {
        self.reset_tree();
        for (_, t) in self.text_tex.drain() {
            glDeleteTextures(1, &t.tex_gl);
        }
        glDeleteVertexArrays(1, &self.vao);
        glDeleteBuffers(1, &self.vbo);
        glDeleteProgram(self.prog);
    }
}

#[inline]
fn abgr_to_rgba_f32(c: u32) -> [f32; 4] {
    [
        (c & 0xff) as f32 / 255.0,
        ((c >> 8) & 0xff) as f32 / 255.0,
        ((c >> 16) & 0xff) as f32 / 255.0,
        ((c >> 24) & 0xff) as f32 / 255.0,
    ]
}

unsafe fn compile_ui_shader(ty: GLenum, src: &str) -> Result<GLuint, String> {
    let sh = glCreateShader(ty);
    let ptr = src.as_ptr() as *const GLchar;
    let len = src.len() as GLint;
    glShaderSource(sh, 1, &ptr, &len);
    glCompileShader(sh);
    let mut ok = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &mut ok);
    if ok == 0 {
        let mut buf = [0u8; 512];
        let mut n = 0;
        glGetShaderInfoLog(sh, 512, &mut n, buf.as_mut_ptr() as *mut GLchar);
        let msg = String::from_utf8_lossy(&buf[..n.max(0) as usize]).into_owned();
        glDeleteShader(sh);
        return Err(msg);
    }
    Ok(sh)
}

unsafe fn compile_ui_program(vs_src: &str, fs_src: &str) -> Result<GLuint, String> {
    let vs = compile_ui_shader(GL_VERTEX_SHADER, vs_src)?;
    let fs = compile_ui_shader(GL_FRAGMENT_SHADER, fs_src)?;
    let p = glCreateProgram();
    glAttachShader(p, vs);
    glAttachShader(p, fs);
    glLinkProgram(p);
    glDeleteShader(vs);
    glDeleteShader(fs);
    let mut ok = 0;
    glGetProgramiv(p, GL_LINK_STATUS, &mut ok);
    if ok == 0 {
        let mut buf = [0u8; 512];
        let mut n = 0;
        glGetProgramInfoLog(p, 512, &mut n, buf.as_mut_ptr() as *mut GLchar);
        let msg = String::from_utf8_lossy(&buf[..n.max(0) as usize]).into_owned();
        glDeleteProgram(p);
        return Err(msg);
    }
    Ok(p)
}
