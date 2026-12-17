use std::cell::RefCell;

type Task = Box<dyn FnOnce() + Send>;
thread_local! {
    static QUEUED: RefCell<Option<Task>> = const { RefCell::new(None) };
}

fn run_encoder() {
    let task = QUEUED.with_borrow_mut(|q| q.take().expect("scheduled encoder"));
    std::thread::spawn(task).join().unwrap();
}

fn enqueue(task: Task) {
    QUEUED.with_borrow_mut(|q| assert!(q.replace(task).is_none()));
}

// JSC handles must be released while their owning context is still alive,
// including when an assertion fails before the worker is drained.
struct ResetPage;
impl Drop for ResetPage {
    fn drop(&mut self) {
        rt::reset_page();
    }
}

#[test]
fn snapshot_survives_repaint_but_callback_does_not_survive_navigation() {
    let js = jsc::Context::new("canvas snapshot");
    let _reset = ResetPage;
    let c = js.ctx();
    rt::begin_page(c);
    rt::set_worker_executor(enqueue);
    let native = c.object();
    c.global().set(c, "native", native);
    threert_canvas2d::install(c, native);

    let eval = |src| c.eval(src, "snapshot.js").unwrap();
    let check = |src| assert!(eval(src).to_bool(c), "{src}");
    eval(
        r#"
        var api = native.c2d, id = api.create(3, 2), called = 0, bytes, mime;
        function save(data, type) { called++; bytes = data; mime = type; }
        function schedule() { return api.encodeBlob(id, "image/unsupported", NaN, save); }
        api.setFillColor(id, 255, 0, 0, 1);
        api.fillRect(id, 0, 0, 3, 2);
    "#,
    );
    check("!api.encodeBlob(0, 'image/png', NaN, save)");
    check("schedule() && !schedule() && !called");
    eval("api.setFillColor(id, 0, 255, 0, 1); api.fillRect(id, 0, 0, 3, 2); api.resize(id, 1, 1);");
    run_encoder();
    check("!called");
    rt::drain();
    check("called === 1 && mime === 'image/png' && bytes instanceof Uint8Array");
    let image = threert_canvas2d::codec::decode(eval("bytes").bytes(c).unwrap()).unwrap();
    assert_eq!((image.width, image.height), (3, 2));
    assert_eq!(image.data, [255u8, 0, 0, 255].repeat(6));

    // Navigating while the encoder is still queued must release the slot
    // when it completes, and discard the callback for the old page.
    check("schedule()");
    rt::reset_page();
    rt::begin_page(c);
    rt::set_worker_executor(enqueue);
    eval("id = api.create(1, 1);");
    check("!schedule()");
    run_encoder();
    rt::drain();
    check("called === 1 && schedule()");
    run_encoder();
    rt::drain();
    check("called === 2");
}
