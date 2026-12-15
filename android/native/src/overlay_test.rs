//! Offline integration test using the production guest, WebGPU and PocketJS
//! on one Metal texture. All CPU readback is confined to this test.
use super::*;
use serde_json::{Value as Json, json};
use std::{fs, path::PathBuf, time::Duration};

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        webgpu::clear_window_target();
        rt::reset_page();
        take_messages();
    }
}

fn capture(guest: &mut Guest, off: &webgpu::Offscreen, overlay: bool) -> Vec<u8> {
    let tex = off.texture();
    let (w, h) = (tex.width(), tex.height());
    for _ in 0..160 {
        advance(guest.ctx().unwrap(), rt::page_now()).unwrap();
        guest.advance_ui().unwrap();
        let frame = webgpu::end_window_frame();
        for msg in take_messages() {
            let msg: Json = serde_json::from_str(&msg).unwrap();
            assert!(
                !matches!(msg["type"].as_str(), Some("error" | "fetch" | "overlay")),
                "{msg}"
            );
        }
        if !frame.drew {
            assert!(guest.presentation(false).is_none(), "UI replaced idle scene");
            webgpu::poll_for(Duration::from_millis(4));
            continue;
        }
        assert!(!frame.blitted, "unexpected intermediate texture");
        let before = off.read_rgba(true).unwrap();
        let row = w as usize * 4;
        let middle = row * (h as usize / 4)..row * (3 * h as usize / 4);
        let painted = before[middle.clone()]
            .chunks_exact(4)
            .filter(|&p| p != &before[..4])
            .count();
        assert!(painted > (w * h / 40) as usize, "missing scene content");
        if !overlay {
            assert!(guest.presentation(true).is_none());
            return before;
        }
        let ui = guest.presentation(true).expect("no overlay");
        ui.present(&tex.create_view(&Default::default()), (w, h), None).unwrap();
        let after = off.read_rgba(true).unwrap();
        assert!(
            after[middle.clone()] == before[middle.clone()],
            "overlay cleared the 3D scene"
        );
        assert!(after[..middle.start] != before[..middle.start], "no title");
        assert!(after[middle.end..] != before[middle.end..], "no controls");
        let errors = webgpu::gpu::take_uncaptured();
        assert!(errors.is_empty(), "{errors:?}");
        return after;
    }
    panic!("no scene rendered");
}

#[test]
#[ignore = "needs a GPU and bundled Android JS, see android/examples/README.md"]
fn pocket_overlay() {
    let _guard = tests::JS_THREAD.lock().unwrap();
    pocket_host::init_logging();
    webgpu::init(&Default::default()).unwrap();
    let root = std::env::var_os("THREERT_OVERLAY_ASSETS")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../out/android/assets"));
    let file = |name: &str| fs::read_to_string(root.join(name)).unwrap();
    for (slug, bench, h) in [
        ("showcase", false, 720),
        ("open", false, 900),
        ("showcase", true, 540),
        ("catalog", false, 540),
        ("library", false, 540),
    ] {
        let w = h * 16 / 9;
        let view = Viewport::new(w, h, h as f32 / 540.).unwrap();
        let mut config = json!({"game":{"slug":slug},"resolution":h,"benchmark":bench,"storage":"{}"});
        let mut bundle = String::new();
        if slug == "library" {
            bundle = file("ui.js");
            config = json!({"catalog":{"provider":"Local","games":[{"slug":"showcase","title":"Orbit Foundry"}]}});
        }
        let format = if slug == "open" {
            wgpu::TextureFormat::Bgra8Unorm
        } else {
            wgpu::TextureFormat::Rgba8Unorm
        };
        let off = webgpu::Offscreen::new(w as u32, h as u32, format);
        let texture = off.texture().clone();
        webgpu::set_window_surface((w as u32, h as u32), (960., 540.), format, move || Ok(texture.clone()));
        let mut guest = Guest::new(
            view,
            format,
            view.boot(config).unwrap(),
            file("runtime.js"),
            &bundle,
            &[],
        )
        .unwrap();
        let _reset = Reset;
        let c = guest.ctx().unwrap();
        if slug == "library" {
            guest.advance_ui().unwrap();
            let ui = guest.presentation(false).expect("launcher can draw alone");
            ui.present(
                &off.texture().create_view(&Default::default()),
                (960, 540),
                Some(wgpu::Color::BLACK),
            )
            .unwrap();
            guest.advance_ui().unwrap();
            assert!(guest.presentation(false).is_none(), "idle launcher redraw");
            continue;
        }
        if bench || slug == "catalog" {
            assert!(matches!(guest, Guest::Script(_)));
            assert!(
                c.eval(
                    "typeof ui === 'undefined' && !ThreeRT.extensions.get('pocket')",
                    "check.js"
                )
                .unwrap()
                .to_bool(c)
            );
            if slug == "catalog" {
                continue;
            }
        }
        guest.eval(&file("three.js"), "three.js").unwrap();
        if slug == "open" {
            guest
                .eval("function frame() { throw Error('duplicate frame'); }", "project.js")
                .unwrap();
            guest
                .eval(include_str!("../../examples/knot-studio.js"), "project.js")
                .unwrap();
        } else {
            guest.eval(&file("showcase.js"), "sample.js").unwrap();
        }
        let first = capture(&mut guest, &off, !bench);
        if bench {
            continue;
        }
        if let Some(dir) = std::env::var_os("THREERT_OVERLAY_PREVIEW") {
            let path = PathBuf::from(dir).join(format!("{slug}.png"));
            fs::write(path, canvas2d::encode_png(w as u32, h as u32, &first)).unwrap();
        }
        let send = |event: Json| dispatch(c, &event.to_string(), None).unwrap();
        let key = |code| {
            for down in [true, false] {
                send(json!({"type":"button","code":code,"down":down}));
            }
        };
        let touch = |phase, x| send(json!({"type":"touch","phase":phase,"id":3,"x":x,"y":485}));
        key("x");
        let still = capture(&mut guest, &off, true);
        touch("down", 690);
        send(json!({"type":"suspend"}));
        touch("up", 690);
        assert!(
            capture(&mut guest, &off, true) == still,
            "cancelled touch activated a button"
        );
        touch("down", 690);
        touch("up", 690);
        let changed = capture(&mut guest, &off, true);
        let row = (w * 4) as usize;
        // Compare just the upper-left text area. A ring may pass through
        // the upper middle of the frame after a camera change.
        let same_title = |a: &[u8], b: &[u8]| {
            (0..h as usize / 6).all(|y| {
                let pixels = y * row..y * row + row / 4;
                a[pixels.clone()] == b[pixels]
            })
        };
        let center = row * (h as usize / 4)..row * (3 * h as usize / 4);
        assert!(!same_title(&still, &changed), "touch did not update the UI");
        assert!(
            still[center.clone()] != changed[center.clone()],
            "touch did not update the scene"
        );
        key("a");
        let pad = capture(&mut guest, &off, true);
        assert!(!same_title(&pad, &changed), "controller did not update the UI");
        assert!(
            pad[center.clone()] != changed[center.clone()],
            "controller did not update the scene"
        );
        // Finger 3 operates a button while finger 4 drags the scene.
        touch("down", 690);
        for (phase, x) in [("down", 300), ("move", 415), ("up", 415)] {
            send(json!({"type":"touch","id":4,"x":x,"y":300,"phase":phase}));
        }
        touch("cancel", 690);
        let drag = capture(&mut guest, &off, true);
        assert!(same_title(&drag, &pad), "cancelled button changed its label");
        assert!(
            drag[center.clone()] != pad[center],
            "drag was swallowed by another pointer"
        );
        assert!(
            guest.presentation(false).is_none(),
            "overlay acquired a buffer without a scene"
        );
    }
}
