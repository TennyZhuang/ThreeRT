//! Actual JSC / Metal rendering through the Android scene adapter. Exercises
//! interleaved native and TSL draws, indexed instancing, edits, culling and
//! disposal. No network access, game assets or external device required.
use super::*;
use serde_json::json;
use std::{path::PathBuf, time::Duration};

struct Session;
impl Drop for Session {
    fn drop(&mut self) {
        webgpu::clear_window_target();
        rt::reset_page();
        take_messages();
    }
}

#[test]
#[ignore = "needs a GPU and node android/build.ts --js-only"]
fn forward_and_tsl_share_a_depth_buffer() {
    let _guard = tests::JS_THREAD.lock().unwrap();
    webgpu::init(&Default::default()).unwrap();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../out/android/assets");
    let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
    for format in [
        wgpu::TextureFormat::Rgba8Unorm,
        wgpu::TextureFormat::Bgra8Unorm,
    ] {
        let off = webgpu::Offscreen::new(320, 180, format);
        let target = off.texture().clone();
        webgpu::set_window_surface((320, 180), (320., 180.), format, move || Ok(target.clone()));
        let page = jsc::Context::new("native-forward");
        let c = page.ctx();
        let _session = Session;
        let boot = Viewport::new(320, 180, 1.)
            .unwrap()
            .boot(json!({
              "game":{"slug":"open"},"storage":"{}","tune":"handheld","preset":"original"
            }))
            .unwrap();
        install(c, &boot, &read("runtime.js")).unwrap();
        c.eval(&read("three.js"), "three.js").unwrap();
        c.eval(r#"
          globalThis.ok=0;
          (async()=>{
            const r=await ThreeRT.createRenderer({prefer:['raster'],fallback:'throw'},{quality:'performance'});
            if(!(r instanceof THREE.WebGPURenderer)||typeof r.rasterStats!=='function')throw Error('Missing native raster');
            r.setSize(320,180,false);
            await r.init();
            const s=new THREE.Scene(),c=new THREE.OrthographicCamera(-1.6,1.6,.9,-.9,.01,8);
            c.position.z=4;
            const geometry=new THREE.PlaneGeometry(.72,.72);
            const red=new THREE.MeshBasicMaterial({color:0xff0000});
            const a=new THREE.Mesh(geometry,red),b=new THREE.Mesh(geometry,red);
            a.position.x=-.9;b.position.x=.9;s.add(a,b);
            const blue=new THREE.MeshBasicNodeMaterial();
            blue.colorNode=TSL.uniform(new THREE.Color(0x0000ff));
            const tile=new THREE.Mesh(new THREE.PlaneGeometry(3,.54),blue);
            tile.position.z=-.1;tile.renderOrder=2;s.add(tile);
            const outside=new THREE.Mesh(geometry,red);
            outside.position.x=6;s.add(outside);
            globalThis.paint=(i)=>{
              if(i===1){red.color.set(0x00ff00);b.position.y=.5;}
              if(i===2){geometry.attributes.position.needsUpdate=true;red.color.set(0xffff00);}
              if(i===3){geometry.dispose();red.dispose();blue.dispose();tile.geometry.dispose();r.dispose();return;}
              r.render(s,c);
              return JSON.stringify(r.rasterStats());
            };
            ok=1;
          })().catch(e=>{globalThis.failure=String(e)+' '+e.stack;ok=-1;});
        "#,"scene.js").unwrap();
        for _ in 0..150 {
            advance(c, rt::page_now()).unwrap();
            if c.eval("ok", "poll").unwrap().to_num(c) != 0. {
                break;
            }
            webgpu::poll_for(Duration::from_millis(4));
        }
        assert_eq!(
            c.eval("ok", "poll").unwrap().to_num(c),
            1.,
            "{}",
            c.eval("globalThis.failure", "poll").unwrap().to_string(c)
        );
        for i in 0..3 {
            let _ = webgpu::take_stats();
            let result = c
                .eval(&format!("paint({i})"), "draw.js")
                .unwrap()
                .to_string(c);
            let info: serde_json::Value = serde_json::from_str(&result).unwrap();
            let f = webgpu::end_window_frame();
            assert!(f.drew && !f.blitted);
            let pixels = off.read_rgba(true).unwrap();
            let errors = webgpu::gpu::take_uncaptured();
            assert!(errors.is_empty(), "{errors:?}");
            let counters = webgpu::take_stats().raster;
            let check = |x: usize, rgb: [u8; 3]| {
                let start = (90 * 320 + x) * 4;
                for k in 0..3 {
                    assert!(
                        pixels[start + k].abs_diff(rgb[k]) <= 1,
                        "{format:?} frame {i} x={x} RGB {:?}, expected {rgb:?}. {info}",
                        &pixels[start..start + 3]
                    );
                }
            };
            check(160, [0, 0, 255]);
            check(70, [[255, 0, 0], [0, 255, 0], [255, 255, 0]][i]);
            check(250, if i == 0 { [255, 0, 0] } else { [0, 0, 255] });
            assert_eq!(info["forward"]["instances"], [2, 4, 4][i], "{info}");
            assert_eq!(info["forward"]["draws"], [1, 2, 2][i], "{info}");
            assert!(info["projection"]["culled"].as_u64().unwrap() > 0, "{info}");
            assert_eq!(counters.draws, [2, 2, 3][i]);
        }
        c.eval("paint(3)", "dispose.js").unwrap();
    }
}
