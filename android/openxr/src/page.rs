//! Thin native guest host. Shares ThreeRT's WebGPU, runtime, DOM shims and JSC.
//! The XR frame loop is the only clock, even with two eye cameras.
use crate::log;
use jsc::{Ctx, Value};
use std::cell::Cell;
thread_local! {
    static WAKE_AT:Cell<f64>=const{Cell::new(f64::INFINITY)};
    static WANT_FRAME:Cell<bool>=const{Cell::new(false)};
    static RNG:Cell<u64>=const{Cell::new(0x9e37_79b9_7f4a_7c15)};
}
fn install_sys(c: Ctx, sys: Value) {
    let def = |name: &str, f: Value| sys.set(c, name, f);
    def("now", c.function(|c, _, _| Ok(c.num(rt::page_now()))));
    def(
        "wakeAt",
        c.function(|c, _, a| {
            let t = a.first().map(|v| v.to_num(c)).unwrap_or(f64::INFINITY);
            WAKE_AT.with(|w| w.set(if t.is_nan() { f64::INFINITY } else { t }));
            Ok(c.undefined())
        }),
    );
    def(
        "requestFrame",
        c.function(|c, _, _| {
            WANT_FRAME.with(|w| w.set(true));
            Ok(c.undefined())
        }),
    );
    def(
        "log",
        c.function(|c, _, a| {
            let level = a.first().map(|v| v.to_string(c)).unwrap_or_default();
            let msg = a.get(1).map(|v| v.to_string(c)).unwrap_or_default();
            log(&format!("[{level}] {msg}"));
            Ok(c.undefined())
        }),
    );
    def(
        "randomBytes",
        c.function(|c, _, a| {
            let v = a.first().copied().unwrap_or(c.undefined());
            if let Some(b) = v.bytes(c) {
                RNG.with(|r| {
                    let mut x = r.get();
                    for byte in b.iter_mut() {
                        x ^= x << 13;
                        x ^= x >> 7;
                        x ^= x << 17;
                        *byte = x as u8;
                    }
                    r.set(x);
                });
            }
            Ok(v)
        }),
    );
    def("storageGet", c.function(|c, _, _| Ok(c.null())));
    def("storageSet", c.function(|c, _, _| Ok(c.undefined())));
    def("resource", c.function(|c, _, _| Ok(c.null())));
    for name in ["navigate", "shell", "closeWindow"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
}
pub struct Page {
    context: jsc::Context,
}
impl Page {
    pub fn new(w: u32, h: u32) -> Result<Self, String> {
        let page = Self {
            context: jsc::Context::new("ThreeRT OpenXR"),
        };
        let c = page.context.ctx();
        rt::begin_page(c);
        let native = c.object();
        c.global().set(c, "__native", native);
        let sys = c.object();
        native.set(c, "sys", sys);
        install_sys(c, sys);
        c.global().set(
            c,
            "__orbitSound",
            c.function(|c, _, args| {
                if let Some(id) = args.first() {
                    crate::audio::play(id.to_i32(c));
                }
                Ok(c.undefined())
            }),
        );
        canvas2d::install(c, native);
        webgpu::install(c, native);
        c.global().set(
            c,
            "__boot",
            c.json(&format!(
                r#"{{"url":"https://orbit.invalid/","width":{w},"height":{h},"dpr":1}}"#
            )),
        );
        c.eval(include_str!("../out/runtime.js"), "runtime.js")?;
        c.eval(include_str!("../out/game.js"), "game.js")?;
        Ok(page)
    }
    pub fn draw(
        &self,
        target: &wgpu::Texture,
        views: &[[f32; 11]; 2],
        hands: &[Option<[f32; 7]>; 2],
    ) -> Result<bool, String> {
        let c = self.context.ctx();
        webgpu::set_window_target(target, target.width() as f64, target.height() as f64);
        let run = || -> Result<bool, String> {
            rt::drain();
            let now = rt::page_now();
            let rt = c.global().get(c, "__rt");
            for (name, due) in [
                ("timers", WAKE_AT.get() <= now + 0.5),
                ("frame", WANT_FRAME.replace(false)),
            ] {
                if due {
                    c.call(rt.get(c, name), Some(rt), &[c.num(now)])?;
                }
            }
            let err = c.global().get(c, "__orbitError");
            if err.to_bool(c) {
                return Err(err.to_string(c));
            }
            let f = c.global().get(c, "__orbitFrame");
            let rays = hands.map(|v| v.map_or_else(|| "null".into(), |r| format!("{r:?}")));
            let input = c.json(&format!("[{},{}]", rays[0], rays[1]));
            Ok(
                c.call(f, None, &[c.num(now), c.json(&format!("{views:?}")), input])?
                    .to_bool(c),
            )
        };
        let result = run();
        let frame = webgpu::end_window_frame();
        webgpu::clear_window_target();
        webgpu::poll();
        Ok(result? && frame.drew)
    }
}
impl Drop for Page {
    fn drop(&mut self) {
        webgpu::clear_window_target();
        rt::reset_page();
    }
}
