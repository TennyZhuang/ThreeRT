//! Memory a page holds outside its script heap: package files, and what a load leaves behind.
use crate::keeper::{Keeper, Task};
use jsc::{Ctx, Value};
use std::cell::RefCell;
use std::ffi::c_void;
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

thread_local! {
    static KEEPER: RefCell<Keeper> = RefCell::default();
}
/// Android has asked for memory back. Its call comes on another thread.
pub(crate) static SHORT: AtomicBool = AtomicBool::new(false);

unsafe extern "C" {
    // Exported by tools/jsc/exports.txt. The name is WebKit's.
    fn JSSynchronousGarbageCollectForDebugging(c: jsc::JSContextRef);
    fn ThreeRTCycleRunLoop();
    // Bionic, since Android 8. The libc crate has it for other systems only.
    fn mallopt(option: std::ffi::c_int, value: std::ffi::c_int) -> std::ffi::c_int;
}
const M_PURGE: std::ffi::c_int = -101;

/// Let the script engine do what it has put off: tell the page which objects are gone (FinalizationRegistry, which
/// is how canvases, images, sounds and GPU resources are given back), and free what a collection found dead.
pub(crate) fn chores() {
    // SAFETY: runs due timers of this thread's own run loop, outside of any script.
    unsafe { ThreeRTCycleRunLoop() };
}

unsafe extern "C" fn unmap(bytes: *mut c_void, length: *mut c_void) {
    // SAFETY: `map` made this mapping of exactly this length, and the engine frees it once.
    unsafe { libc::munmap(bytes, length as usize) };
}

/// Hand `length` bytes at `bytes`, a mapping of our own, to the page as an ArrayBuffer.
fn adopt(c: Ctx, bytes: *mut c_void, length: usize) -> Value {
    // SAFETY: the mapping stays until the engine calls `unmap` with its length.
    Value(unsafe {
        jsc::JSObjectMakeArrayBufferWithBytesNoCopy(c.0, bytes, length, Some(unmap), length as *mut c_void, std::ptr::null_mut())
    } as _)
}

/// A file as an ArrayBuffer without reading it into memory. Android can drop the pages again at any time and
/// reads them back when the page looks, so half a gigabyte of street geometry costs what is in use of it.
/// Writes of the page stay its own. Files of a verified package are never changed in place.
pub(crate) fn file(c: Ctx, path: &str) -> std::io::Result<Value> {
    let file = std::fs::File::open(path)?;
    let length = file.metadata()?.len() as usize;
    arrived(length);
    if length < 1 << 20 {
        return Ok(super::binary(c, std::fs::read(path)?));
    }
    // SAFETY: a new private mapping of a file that is open for reading.
    let bytes = unsafe { libc::mmap(std::ptr::null_mut(), length, libc::PROT_READ | libc::PROT_WRITE, libc::MAP_PRIVATE, file.as_raw_fd(), 0) };
    if bytes == libc::MAP_FAILED {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: advice on the mapping just made. A loader reads the file from front to back.
    unsafe { libc::madvise(bytes, length, libc::MADV_WILLNEED) };
    Ok(adopt(c, bytes, length))
}

/// Collect what the page has dropped, and free it before returning.
///
/// The engine collects by itself once a page has allocated about as much again as it held after the last time,
/// which after loading a street is another gigabyte. Even then it frees decoded images and large arrays from a
/// run loop timer, and this host has no run loop, so they stay. `JSGarbageCollect` only asks for such a timer.
pub(crate) fn collect(c: Ctx) {
    canvas2d::trim();
    // SAFETY: a live context on its own thread. The function takes the engine's lock itself.
    unsafe { JSSynchronousGarbageCollectForDebugging(c.0) };
    // SAFETY: gives the pages the allocator has free back to Android.
    unsafe { mallopt(M_PURGE, 0) };
}

/// A page has gone.
pub(crate) fn reset() {
    KEEPER.set(Keeper::default());
}

/// `bytes` go to the page: part of a load if they are many.
pub(crate) fn arrived(bytes: usize) {
    KEEPER.with_borrow_mut(|k| k.arrived(bytes, Instant::now()));
}

/// After a frame: tidy up when a load has ended or Android runs short.
pub(crate) fn frame(c: Ctx) {
    chores();
    let short = SHORT.swap(false, Ordering::Relaxed);
    let now = Instant::now();
    match KEEPER.with_borrow_mut(|k| k.due(now, short, held)) {
        Task::Nothing => {}
        Task::Trim => canvas2d::trim(),
        Task::Collect => {
            let before = held();
            collect(c);
            let after = held();
            KEEPER.with_borrow_mut(|k| k.settled(after));
            let [images, decoded, encoded, canvases, drawn] = canvas2d::usage();
            log::info!("Memory: {} -> {} MiB in {} ms{}; {images} images {} + {} MiB, {canvases} canvases {} MiB", before >> 20, after >> 20,
                now.elapsed().as_millis(), if short { ", Android is short" } else { "" }, decoded >> 20, encoded >> 20, drawn >> 20);
        }
    }
}

/// Memory of the process that no file backs, in bytes.
fn held() -> u64 {
    let pages = |s: Option<&str>| s.and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let statm = std::fs::read_to_string("/proc/self/statm").unwrap_or_default();
    let mut fields = statm.split(' ').skip(1);
    // SAFETY: asks for a constant.
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as u64;
    pages(fields.next()).saturating_sub(pages(fields.next())) * page
}
