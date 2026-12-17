use super::*;
use crate::cmd::{self, NONE, op};

fn pass(parts: &[&[u32]]) -> Vec<u32> {
    let mut w = vec![op::BEGIN_RENDER_PASS, 0, 0, 0, 0, NONE, NONE];
    w.extend([op::RASTER, parts.iter().map(|p| 1 + p.len() as u32).sum()]);
    for p in parts {
        w.push(p.len() as u32);
        w.extend_from_slice(p);
    }
    w.push(op::END_PASS);
    w
}

#[test]
fn reject_bad_ranges_slots_and_partial_chunks() {
    let draw = [1, 3, 2, 1, 2, 12, 1, 1, 1, 3, 4];
    let two = [draw, draw].concat();
    let ok = cmd::validate(&pass(&[&two, &draw])).unwrap();
    assert_eq!(
        (ok.passes, ok.draws, ok.raster.batches, ok.raster.draws),
        (1, 3, 1, 3)
    );
    for split in 0..draw.len() {
        let words = pass(&[&draw[..split], &draw[split..]]);
        assert!(cmd::validate(&words).is_err(), "chunk boundary {split}");
    }
    assert!(cmd::validate(&pass(&[])).is_err());
    for (slot, value) in [
        (0, 0),
        (1, u32::MAX),
        (4, u32::MAX),
        (5, 0),
        (6, 2),
        (7, 9),
        (8, 17),
        (9, 0),
        (10, 0),
    ] {
        let mut bad = draw;
        bad[slot] = value;
        assert!(cmd::validate(&pass(&[&bad])).is_err(), "slot {slot}");
    }
    let mut compute = vec![op::BEGIN_COMPUTE_PASS, 0, NONE, NONE];
    compute.extend_from_slice(&pass(&[&draw])[7..]);
    assert!(cmd::validate(&compute).is_err());
    assert!(cmd::validate(&pass(&[&draw])[7..]).is_err());
}

#[test]
fn native_ownership_ends_when_a_slot_is_recycled() {
    let mut slab = Slab::default();
    let old = slab.insert(Res::CommandBuffer(None));
    slab.mark_raster(old, RasterAccess::Native);
    assert!(slab.raster_access(old) == Some(RasterAccess::Native));
    slab.remove(old);
    let new = slab.insert(Res::CommandBuffer(None));
    assert_ne!(new, old);
    slab.mark_raster(old, RasterAccess::Shared);
    assert!(slab.raster_access(old).is_none() && slab.raster_access(new).is_none());
}

#[test]
fn retained_ids_do_not_wrap_or_truncate_the_high_bit() {
    let mut slab = Slab::default();
    let first = slab.insert(Res::CommandBuffer(None));
    for generation in 0..(1u32 << (32 - crate::res::INDEX_BITS)) {
        let id = first | (generation << crate::res::INDEX_BITS);
        assert!(slab.remove(id).is_some());
        let next = slab.insert(Res::CommandBuffer(None));
        assert_ne!(next, first);
        assert!(slab.get(first).is_none());
        if id > i32::MAX as u32 {
            let p = [id, 3, 1, 0, 0, id, 1, 1, 1, id, id];
            let d = packet(&mut Reader::new(&p)).unwrap();
            assert_eq!([d.pipeline, d.index, d.groups[0], d.buffers[0]], [id; 4]);
        }
    }
    assert_eq!(slab.live, 1);
    slab.clear();
    assert_eq!(slab.live, 0);
}

#[test]
#[ignore = "needs a GPU, JavaScriptCore and the repository esbuild installation"]
fn raster_jsc_pixels_and_validation() {
    // npm installs a shell wrapper in .bin on Windows. Run the package's
    // Node launcher directly there. Unix may have a native binary at either path.
    #[cfg(windows)]
    let mut esbuild = {
        let mut node = std::process::Command::new("node");
        node.arg("../node_modules/esbuild/bin/esbuild");
        node
    };
    #[cfg(not(windows))]
    let mut esbuild = std::process::Command::new("../node_modules/.bin/esbuild");
    let bundle = esbuild
        .args([
            "js/webgpu.ts",
            "--bundle",
            "--format=iife",
            "--target=es2019",
            "--global-name=web",
        ])
        .output()
        .unwrap();
    assert!(
        bundle.status.success(),
        "{}",
        String::from_utf8_lossy(&bundle.stderr)
    );
    let gpu = crate::init(&Default::default()).unwrap();
    crate::gpu::reset_errors();
    let cx = jsc::Context::new("raster-test");
    let c = cx.ctx();
    rt::begin_page(c);
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            rt::reset_page();
        }
    }
    let _reset = Reset;
    let native = c.object();
    c.global().set(c, "__native", native);
    crate::install_with_tuning(c, native, true);
    c.eval(&String::from_utf8(bundle.stdout).unwrap(), "webgpu.js")
        .unwrap();
    let js = |source: &str| c.eval(source, "raster-test.js").unwrap();
    js(r#"
        const gpu = __native.gpu;
        __native.sys = {now: () => 0};
        const check = (a,msg) => { if(!a) throw Error(msg); };
        gpu.raster = 0;
        web.installWebGPU();
        check(!GPURenderPassEncoder.prototype._raster, 'feature disabled');
        gpu.raster = 1;
        web.installWebGPU();
        const device = new GPUDevice();
        const errors = [];
        device.onuncapturederror = e => errors.push(e.error.message);
        const target = device.createTexture({size:[16,4], format:'rgba8unorm', usage:17});
        const view = target.createView(), sampler = device.createSampler();
        const sh = device.createShaderModule({code:
            '@group(0) @binding(0) var<uniform> color:vec4f;' +
            '@vertex fn vs(@location(0) p:vec2f) -> @builtin(position) vec4f {return vec4f(p,0.,1.);}' +
            '@fragment fn fs() -> @location(0) vec4f {return color;}'});
        const pipe = device.createRenderPipeline({layout:'auto',
            vertex:{module:sh,entryPoint:'vs',buffers:[{arrayStride:8,attributes:[{shaderLocation:0,offset:0,format:'float32x2'}]}]},
            fragment:{module:sh,entryPoint:'fs',targets:[{format:'rgba8unorm'}]}});
        function make(array,usage){
            const b = device.createBuffer({size:array.byteLength,usage:usage|8});
            device.queue.writeBuffer(b,0,array); return b;
        }
        function color(c) {
            const b = make(new Float32Array(c),64);
            return device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:b}}]});
        }
        const red=color([1,0,0,1]), green=color([0,1,0,1]), blue=color([0,0,1,1]);
        const data = new Float32Array(64);
        data.set([0,0,-1,-1,3,-1,-1,3]);
        const pos=make(data,32), blank=make(new Float32Array(8),32);
        const i16=make(new Uint16Array([0,1,2,3]),16), i32=make(new Uint32Array([0,1,2,3]),16);
        const desc={colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]};
        const enc=device.createCommandEncoder(), pass=enc.beginRenderPass(desc);
    "#);
    let id = |obj: &str| js(&format!("{obj}._id")).to_u32(c);
    let target = id("target");
    let target_view = id("view");
    let tex = texture(target).unwrap();
    assert!(view(target_view).is_some() && sampler(id("sampler")).is_some());
    assert!(!release(target) && !release(id("pos")));
    let vertex = insert_buffer(buffer(id("pos")).unwrap());
    let (pipeline, group) = {
        let (p, g) = (id("pipe"), id("red"));
        STATE.with(|s| {
            let st = s.borrow();
            (
                st.slab.render_pipeline(p).unwrap().clone(),
                st.slab.bind_group(g).unwrap().clone(),
            )
        })
    };
    let pipeline = insert_pipeline(pipeline);
    let group = insert_bind_group(group);
    js(&format!("const vp={vertex}, pp={pipeline}, gp={group};"));
    js(r#"
        function throws(fn) { let caught=false; try {fn();} catch(e){caught=true;} check(caught,'missing argument error'); }
        throws(()=>pass._raster(new Float32Array(10),10));
        throws(()=>pass._raster(new Uint32Array(10),11));
        throws(()=>pass._raster(new Uint32Array(10),.5));
        throws(()=>pass._raster(new Uint32Array(1<<20),1<<20));
        throws(()=>device.queue.submit([pos]));
        gpu.release([vp,pp,gp],3); // Only the native owner may release these IDs.
        gpu.submit([pp],1);
        check(gpu.takeErrors()[1].includes('command buffer'), 'non-command rejected');
        const words = new Uint32Array(64).subarray(3);
        words.set([pp,3,1,1,4,i16._id,0,1,1,gp,vp]);
        pass.setScissorRect(0,0,4,4);
        pass._raster(words,11);
        pass._raster(words,11);
        words[5]=i32._id; words[6]=1;
        pass._raster(words,11);
        words.fill(0);
        pass.setScissorRect(4,0,4,4);
        pass.setPipeline(pipe); pass.setBindGroup(0,green); pass.setVertexBuffer(0,pos);
        pass.draw(3,1,1);
        pass.setVertexBuffer(0,blank);
        pass.setScissorRect(8,0,4,4);
        words.set([pp,3,1,1,0,i16._id,0,1,1,gp,vp]);
        pass._raster(words,11);
        pass.setScissorRect(12,0,4,4);
        words[5]=0; words[9]=blue._id;
        words.copyWithin(11,0,11);words.copyWithin(22,0,11);
        pass._raster(words,33);
        pass.end();
        throws(()=>pass._raster(words,11));
        device.queue.submit([enc.finish()]);
        check(errors.length===0,errors.join(','));
    "#);
    crate::end_window_frame();
    let stats = crate::take_stats();
    assert_eq!((stats.passes, stats.draws), (1, 8));
    assert_eq!(
        stats.raster,
        Counters {
            batches: 3,
            draws: 7,
            state_changes: 12,
            state_reused: 13
        }
    );
    let (_, _, px) = crate::image::read_rgba(&gpu.device, &gpu.queue, &tex, true, false).unwrap();
    for (i, pixel) in px.chunks_exact(4).enumerate() {
        let expected = match (i % 16) / 4 {
            0 | 2 => [255, 0, 0, 255],
            1 => [0, 255, 0, 255],
            _ => [0, 0, 255, 255],
        };
        assert_eq!(pixel, expected, "pixel {i}");
    }
    // Two submissions in one batched frame must see their own uniforms.
    // An external buffer clone must also disable cross-frame JS upload elision.
    let make = |usage| {
        insert_buffer(gpu.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: 16,
            usage,
            mapped_at_creation: false,
        }))
    };
    use wgpu::BufferUsages as U;
    let uniform = make(U::COPY_DST | U::UNIFORM);
    let no_copy = make(U::VERTEX);
    let wrong_usage = make(U::COPY_DST | U::INDEX);
    let layout = STATE.with(|s| {
        s.borrow()
            .slab
            .render_pipeline(pipeline)
            .unwrap()
            .get_bind_group_layout(0)
    });
    let color = insert_bind_group(gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &layout,
        entries: &[wgpu::BindGroupEntry {
            binding: 0,
            resource: buffer(uniform).unwrap().as_entire_binding(),
        }],
    }));
    for invalid in [0, id("pos"), id("red"), color, pipeline, no_copy, wrong_usage] {
        assert!(!upload(invalid, 0, &[0; 4]));
    }
    assert!(!upload(uniform, 2, &[0; 4]));
    assert!(!upload(uniform, 0, &[0; 3]));
    assert!(!upload(uniform, 12, &[0; 8]));
    assert!(!upload(uniform, u64::MAX - 3, &[0; 4]));
    assert!(!upload(uniform, 20, &[]));
    assert!(upload(uniform, 16, &[]));
    assert_eq!(crate::stats().writes, 0);
    js(&format!("const nativeColor={color};"));
    js(r#"
        const other = device.createTexture({size:[16,4], format:'rgba8unorm', usage:17});
        const firstView = other.createView();
        function nativeDraw(view) {
            const encoder = device.createCommandEncoder();
            const p = encoder.beginRenderPass({colorAttachments:[{view,loadOp:'clear',storeOp:'store'}]});
            p._raster(new Uint32Array([pp,3,1,1,0,0,0,1,1,nativeColor,vp]),11);
            p.end();
            device.queue.submit([encoder.finish()]);
            check(errors.length===0,errors.join(','));
        }
        device.queue.writeBuffer(pos,0,data);
    "#);
    let rgba = |c: [f32; 4]| c.into_iter().flat_map(f32::to_ne_bytes).collect::<Vec<_>>();
    let red = rgba([1., 0., 0., 1.]);
    let blue = rgba([0., 0., 1., 1.]);
    assert!(upload(vertex, 0, &[0; 8]));
    assert!(upload(uniform, 0, &red));
    assert!(upload(uniform, 0, &red));
    js("nativeDraw(firstView); device.queue.writeBuffer(pos,0,data);");
    assert!(upload(uniform, 0, &blue[..8]));
    assert!(upload(uniform, 8, &blue[8..]));
    js("nativeDraw(view);");
    crate::end_window_frame();
    let writes = crate::take_stats();
    assert_eq!((writes.writes, writes.upload_ops), (7, 7));
    assert_eq!((writes.write_bytes, writes.upload_bytes), (568, 568));
    let other = texture(id("other")).unwrap();
    for (texture, expected) in [(&other, [255, 0, 0, 255]), (&tex, [0, 0, 255, 255])] {
        let (_, _, pixels) = crate::image::read_rgba(&gpu.device, &gpu.queue, texture, true, false).unwrap();
        assert!(pixels.chunks_exact(4).all(|p| p == expected));
    }
    // Retiring old uniforms must not split an independent upload batch.
    // A destroy of the upload destination itself must still order it.
    if crate::submit_mode() == crate::SubmitMode::Batch {
        js(r#"
            const fresh = device.createBuffer({size:256, usage:72});
            for(let i=0;i<64;i++) {
                const old = device.createBuffer({size:4,usage:72});
                device.queue.writeBuffer(fresh,4*i,new Uint32Array([i+1]));
                old.destroy();
            }
        "#);
        assert_eq!(crate::stats().submits, 0);
        js("fresh.destroy()");
        assert_eq!(crate::take_stats().submits, 1);
        js("nativeDraw(view); device.createBuffer({size:4,usage:72}).destroy()");
        assert_eq!(crate::take_stats().submits, 1);
    }
    assert!([color, uniform, wrong_usage, no_copy].into_iter().all(release));
    assert!(!upload(uniform, 0, &red));
    check_long_stream(c);
    assert!(release(vertex) && release(group) && release(pipeline));
    assert!(buffer(vertex).is_none() && !release(vertex));
    js(r#"
        const e=device.createCommandEncoder(), p=e.beginRenderPass(desc);
        p._raster(words,11);p.end();
        device.queue.submit([e.finish()]);
        check(errors.length===1 && errors[0].includes('native raster'), 'stale id submitted: '+errors);
        pos.destroy();target.destroy();
    "#);
    assert!(buffer(id("pos")).is_none() && texture(target).is_none() && view(target_view).is_none());
    assert_eq!(
        crate::stats().raster.draws,
        0,
        "invalid submit must not be credited"
    );
}

/// Force command stream growth within a batch. The optional CPU benchmark
/// compares equivalent draws, with explicit JS state caching on the normal
/// WebGPU path. The prepacked list case assumes a retained native draw list.
fn check_long_stream(c: jsc::Ctx) {
    const N: u64 = 1024;
    c.eval(
        r#"
        const one = new Uint32Array([pp,3,1,1,0,i16._id,0,1,1,gp,vp]);
        const lists = [new Uint32Array(11*1024),new Uint32Array(11*1024)];
        for(let i=0;i<1024;i++) {
            for(const list of lists)list.set(one,i*11);
            if(i&1)lists[1][i*11+9]=green._id;
        }
        function exercise(mode,changing) {
            const encoder=device.createCommandEncoder(), p=encoder.beginRenderPass(desc);
            if(mode===0){
                p.setPipeline(pipe);p.setVertexBuffer(0,pos);p.setIndexBuffer(i16,'uint16');
                let bound=null;
                for(let i=0;i<1024;i++){
                    const group=(changing && (i&1))?green:red;
                    if(bound!==group){p.setBindGroup(0,group);bound=group;}
                    p.drawIndexed(3,1,1);
                }
            } else if(mode===1) {
                for(let i=0;i<1024;i++){
                    one[9]=(changing && (i&1))?green._id:gp;
                    p._raster(one,11);
                }
            } else {
                p._raster(lists[changing],lists[changing].length);
            }
            p.end();device.queue.submit([encoder.finish()]);
            check(errors.length===0,errors.join(','));
        }
    "#,
        "recording.js",
    )
    .unwrap();
    let bench = std::env::var_os("THREERT_BENCH_RASTER").is_some();
    let exercise = c.global().get(c, "exercise");
    let mut timings: [Vec<u64>; 6] = Default::default();
    for round in 0..if bench { 27 } else { 1 } {
        for base in 0..6 {
            let case = (base + round) % 6;
            let mode = case % 3;
            let changed = case / 3;
            let args = [c.num(mode as f64), c.num(changed as f64)];
            let start = std::time::Instant::now();
            c.call(exercise, None, &args).unwrap();
            let elapsed = start.elapsed().as_nanos() as u64;
            let stats = crate::take_stats();
            crate::end_window_frame();
            crate::wait_idle();
            crate::take_stats();
            assert_eq!(stats.draws, N);
            if mode != 0 {
                assert_eq!((stats.raster.batches, stats.raster.draws), (1, N));
                assert_eq!(stats.raster.state_changes, if changed == 0 { 4 } else { N + 3 });
            }
            if round >= 6 {
                timings[case].push(elapsed);
            }
        }
    }
    if bench {
        for (i, times) in timings.iter_mut().enumerate() {
            times.sort_unstable();
            eprintln!(
                "CPU record+encode {} changing={} median {} ns/draw",
                ["webgpu", "single", "list"][i % 3],
                i / 3,
                times[times.len() / 2] / N
            );
        }
    }
}
