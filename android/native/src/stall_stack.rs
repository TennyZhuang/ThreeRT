//! Diagnostic builds only. Capture this app's own render-thread program counters.
//! Do not allocate, lock, call the loader, unwind or log from a signal handler.
use std::{
    ffi::CStr,
    mem::MaybeUninit,
    sync::atomic::{AtomicI32, AtomicUsize, Ordering::*},
    time::Duration,
};

const SIGNAL: i32 = libc::SIGURG; // Ignored by default.
const CAP: usize = 36;
static TID: AtomicI32 = AtomicI32::new(0);
static LOW: AtomicUsize = AtomicUsize::new(0);
static HIGH: AtomicUsize = AtomicUsize::new(0);
static COUNT: AtomicUsize = AtomicUsize::new(0);
static FRAMES: [AtomicUsize; CAP] = [const { AtomicUsize::new(0) }; CAP];

unsafe extern "C" fn snapshot(_: i32, _: *mut libc::siginfo_t, context: *mut libc::c_void) {
    if context.is_null() || unsafe { libc::gettid() } != TID.load(Acquire) {
        return;
    }
    // SAFETY: SA_SIGINFO supplies the interrupted thread's AArch64 context.
    let m = unsafe { &(*context.cast::<libc::ucontext_t>()).uc_mcontext };
    FRAMES[0].store(m.pc as usize, Relaxed);
    FRAMES[1].store(m.regs[30] as usize, Relaxed);
    let mut n = 2;
    let mut fp = m.regs[29] as usize;
    let mut low = m.sp as usize;
    let high = HIGH.load(Relaxed);
    if low >= LOW.load(Relaxed) && low < high {
        while n < CAP && fp >= low && fp <= high - 16 && fp % 16 == 0 {
            // SAFETY: read a single aligned frame record on this thread's
            // live stack. Stop at the original pthread bounds or a broken
            // frame pointer chain. Never read below the interrupted SP.
            let (parent, lr): (usize, usize);
            unsafe {
                std::arch::asm!("ldp {prev}, {lr}, [{fp}]",prev=out(reg) parent,
                lr=out(reg) lr,fp=in(reg) fp,options(nostack,readonly,preserves_flags));
            }
            if lr == 0 {
                break;
            }
            FRAMES[n].store(lr, Relaxed);
            n += 1;
            low = fp + 16;
            fp = parent;
        }
    }
    COUNT.store(n, Release);
}

pub struct Sampler {
    tid: i32,
    previous: libc::sigaction,
}
impl Sampler {
    /// Initialize on the owner thread, before entering the diagnostics worker.
    pub fn new() -> Option<Self> {
        // SAFETY: query the current pthread using storage of the exact ABI types.
        unsafe {
            let mut attr = MaybeUninit::uninit();
            if libc::pthread_getattr_np(libc::pthread_self(), attr.as_mut_ptr()) != 0 {
                return None;
            }
            let mut attr = attr.assume_init();
            let mut base = std::ptr::null_mut();
            let mut size = 0;
            let result = libc::pthread_attr_getstack(&attr, &mut base, &mut size);
            libc::pthread_attr_destroy(&mut attr);
            if result != 0 || base.is_null() || size < 16 {
                return None;
            }
            let end = (base as usize).checked_add(size)?;
            let mut previous: libc::sigaction = std::mem::zeroed();
            if libc::sigaction(SIGNAL, std::ptr::null(), &mut previous) != 0
                || !matches!(previous.sa_sigaction, libc::SIG_DFL | libc::SIG_IGN)
            {
                log::error!("stack sampling disabled, signal in use");
                return None;
            }
            let mut action: libc::sigaction = std::mem::zeroed();
            action.sa_sigaction = snapshot as *const () as usize;
            action.sa_flags = libc::SA_SIGINFO | libc::SA_RESTART;
            libc::sigemptyset(&mut action.sa_mask);
            if libc::sigaction(SIGNAL, &action, std::ptr::null_mut()) != 0 {
                return None;
            }
            let tid = libc::gettid();
            LOW.store(base as usize, Relaxed);
            HIGH.store(end, Relaxed);
            TID.store(tid, Release);
            log::error!("render stall stack sampler enabled tid={tid}");
            Some(Self { tid, previous })
        }
    }

    pub fn sample(&self) {
        COUNT.store(0, Release);
        // SAFETY: constrain the signal to this process and the exact owner
        // thread captured at startup. An exited thread id fails cleanly.
        if unsafe { libc::tgkill(libc::getpid(), self.tid, SIGNAL) } != 0 {
            return;
        }
        for _ in 0..20 {
            let n = COUNT.load(Acquire);
            if n != 0 {
                for (i, frame) in FRAMES[..n].iter().enumerate() {
                    // Strip AArch64 return address signing bits. Log only a
                    // library basename and module-relative code offset.
                    let addr = frame.load(Relaxed) & 0x0000_ffff_ffff_ffff;
                    let mut info = MaybeUninit::<libc::Dl_info>::uninit();
                    // SAFETY: dladdr expects a code address and writable output.
                    // System libraries and this host stay loaded during sampling.
                    if unsafe { libc::dladdr(addr as *const _, info.as_mut_ptr()) } != 0 {
                        let info = unsafe { info.assume_init() };
                        if !info.dli_fname.is_null() {
                            let path = unsafe { CStr::from_ptr(info.dli_fname) }.to_string_lossy();
                            let name = path.rsplit('/').next().unwrap_or("?");
                            let offset = addr.saturating_sub(info.dli_fbase as usize);
                            log::error!("render #{i:02} {name}+0x{offset:x}");
                        }
                    }
                }
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        log::error!("render stack request did not complete");
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        TID.store(0, Release);
        // SAFETY: restore the previous disposition only if we still own it.
        unsafe {
            let mut current: libc::sigaction = std::mem::zeroed();
            if libc::sigaction(SIGNAL, std::ptr::null(), &mut current) == 0
                && current.sa_sigaction == snapshot as *const () as usize
            {
                libc::sigaction(SIGNAL, &self.previous, std::ptr::null_mut());
            }
        }
    }
}
