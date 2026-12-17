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

#[test]
#[ignore = "needs a GPU and node android/build.ts --js-only"]
fn portable_policy_draws_with_native_simplification() {
    let _guard = tests::JS_THREAD.lock().unwrap();
    webgpu::init(&Default::default()).unwrap();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../out/android/assets");
    let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
    let format = wgpu::TextureFormat::Rgba8Unorm;
    let off = webgpu::Offscreen::new(320, 180, format);
    let target = off.texture().clone();
    webgpu::set_window_surface((320, 180), (320., 180.), format, move || Ok(target.clone()));
    let page = jsc::Context::new("portable");
    let c = page.ctx();
    let _session = Session;
    let boot = Viewport::new(320, 180, 1.)
        .unwrap()
        .boot(json!({
            "game":{}, "storage":"{}", "tune":"stock", "preset":"original",
            "benchmark":true, "optimize":true, "fixed":true, "resolution":180
        }))
        .unwrap();
    install(c, &boot, &read("runtime.js")).unwrap();
    c.eval(&read("portable.js"), "portable.js").unwrap();
    c.eval(&read("three.js"), "three.js").unwrap();
    c.eval(
        r#"
      globalThis.ready=0;
      (async()=>{
        const r=new THREE.WebGPURenderer({antialias:true});
        __portable.renderer(r);
        r.setSize(320,180,false);
        await r.init();
        const s=new THREE.Scene(),cam=new THREE.PerspectiveCamera(50,16/9,.1,10);
        cam.position.z=4;
        const g=new THREE.SphereGeometry(1,60,36),source=g.index;
        const m=new THREE.MeshBasicNodeMaterial({color:0xff0000});
        const o=new THREE.Mesh(g,m);
        s.add(o);
        const pass=TSL.pass(s,cam),pipeline=new THREE.RenderPipeline(r,pass.getTextureNode());
        __portable.graph(pipeline);
        globalThis.draw=()=>{
          pipeline.render();
          if(g.index!==source||o.material!==m)throw Error('Source mutated');
          return JSON.stringify(__portable.stats(r));
        };
        globalThis.release=()=>{pipeline.dispose();g.dispose();m.dispose();r.dispose();};
        ready=1;
      })().catch(e=>{globalThis.failure=String(e)+' '+e.stack;ready=-1;});
    "#,
        "portable-scene.js",
    )
    .unwrap();
    for _ in 0..150 {
        advance(c, rt::page_now()).unwrap();
        if c.eval("ready", "poll").unwrap().to_num(c) != 0. {
            break;
        }
        webgpu::poll_for(Duration::from_millis(4));
    }
    assert_eq!(
        c.eval("ready", "poll").unwrap().to_num(c),
        1.,
        "{}",
        c.eval("globalThis.failure", "poll").unwrap().to_string(c)
    );
    let result = c.eval("draw()", "draw.js").unwrap().to_string(c);
    let info: serde_json::Value = serde_json::from_str(&result).unwrap();
    assert!(webgpu::end_window_frame().drew);
    let pixels = off.read_rgba(true).unwrap();
    let errors = webgpu::gpu::take_uncaptured();
    assert!(errors.is_empty(), "{errors:?}");
    let center = &pixels[(90 * 320 + 160) * 4..][..3];
    assert!(
        center[0] > 220 && center[1] < 20 && center[2] < 20,
        "{center:?}"
    );
    assert_eq!(info["plan"], "inline", "{info}");
    assert_eq!(info["geometry"]["native"], true, "{info}");
    assert_eq!(info["geometry"]["reduced"], 1, "{info}");
    c.eval("release()", "dispose.js").unwrap();
}
