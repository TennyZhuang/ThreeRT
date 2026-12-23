//! Pure-Rust Canvas 2D, image codec, and text layout backend (`tiny-skia` + `cosmic-text` + `image`).
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

mod bitfont;
mod blit;
pub mod canvas;
pub mod codec;
pub mod fonts;
pub mod textblock;

use crate::Bitmap;
use canvas::{Canvas, Gradient, Path, Pattern};

pub struct Surface {
    pub width: u32,
    pub height: u32,
    pub canvas: Option<Box<Canvas>>,
    pub version: u64,
    /// premultiplied RGBA8, top-down, stride = width * 4
    pub data: Vec<u8>,
    source: Option<Encoded>,
}

// Uploaded static images usually live as long as their Three.js texture, but
// their CPU copies are rarely needed afterwards. Keep the exact encoded bytes
// that produced them. If a drawing, snapshot or second upload needs them
// again, restore once and keep the decoded pixels for subsequent reads,
// until `trim` finds that there have been none for a while.
struct Encoded {
    bytes: Vec<u8>,
    restored: OnceCell<Vec<u8>>,
    idle: Cell<bool>,
}

thread_local! {
    static NEXT_ID: Cell<u32> = const { Cell::new(1) };
    pub static SURFACES: RefCell<HashMap<u32, Surface>> = RefCell::new(HashMap::new());
    pub static PATHS: RefCell<HashMap<u32, Path>> = RefCell::new(HashMap::new());
    pub static GRADIENTS: RefCell<HashMap<u32, Rc<RefCell<Gradient>>>> = RefCell::new(HashMap::new());
    pub static PATTERNS: RefCell<HashMap<u32, Rc<Pattern>>> = RefCell::new(HashMap::new());
}

const MAX_SIDE: u32 = 32767;
const MAX_AREA: u64 = 268_435_456;

pub fn next_id() -> u32 {
    NEXT_ID.with(|n| {
        let v = n.get();
        n.set(if v == u32::MAX { 1 } else { v + 1 });
        v
    })
}

fn alloc_pixels(w: u32, h: u32) -> (u32, u32, Vec<u8>) {
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || w as u64 * h as u64 > MAX_AREA {
        return (w, h, Vec::new());
    }
    let n = w as usize * h as usize * 4;
    let mut v = Vec::new();
    if v.try_reserve_exact(n).is_err() {
        return (w, h, Vec::new());
    }
    v.resize(n, 0);
    (w, h, v)
}

impl Surface {
    pub fn pixels(&self) -> &[u8] {
        if let Some(source) = &self.source {
            source.idle.set(false);
        }
        if self.data.is_empty() {
            if let Some(source) = &self.source {
                return source.restored.get_or_init(|| {
                    codec::decode(&source.bytes).ok()
                        .filter(|d| (d.width, d.height) == (self.width, self.height))
                        .map(|d| d.data).unwrap_or_default()
                });
            }
        }
        &self.data
    }

    /// A 2D canvas of its own, in no page's table: transparent, the default state. (Without pixels when it is empty
    /// or too large to allocate: every draw on it is then a no-op.)
    pub fn canvas(w: u32, h: u32) -> Surface {
        let (w, h, data) = alloc_pixels(w, h);
        let canvas = Canvas::new(if data.is_empty() { 0 } else { w }, if data.is_empty() { 0 } else { h });
        Surface { width: w, height: h, canvas: Some(Box::new(canvas)), version: 1, data, source: None }
    }
}

pub fn create_canvas(w: u32, h: u32) -> u32 {
    let id = next_id();
    SURFACES.with(|s| s.borrow_mut().insert(id, Surface::canvas(w, h)));
    id
}

pub fn resize_canvas(id: u32, w: u32, h: u32) -> bool {
    SURFACES.with(|s| {
        let mut s = s.borrow_mut();
        let Some(surf) = s.get_mut(&id) else { return false };
        if surf.canvas.is_none() {
            return false;
        }
        let (w, h, data) = alloc_pixels(w, h);
        surf.canvas = Some(Box::new(Canvas::new(if data.is_empty() { 0 } else { w }, if data.is_empty() { 0 } else { h })));
        surf.data = data;
        surf.width = w;
        surf.height = h;
        surf.version += 1;
        true
    })
}

pub fn insert_image(width: u32, height: u32, data: Vec<u8>) -> u32 {
    let id = next_id();
    SURFACES.with(|s| s.borrow_mut().insert(id, Surface { width, height, canvas: None, version: 1, data, source: None }));
    id
}

pub(crate) fn insert_decoded(img: codec::Decoded, bytes: Vec<u8>) -> u32 {
    let size = img.data.len();
    let id = insert_image(img.width, img.height, img.data);
    if size >= 1024 * 1024 && bytes.capacity() < size / 2 {
        SURFACES.with_borrow_mut(|s| {
            s.get_mut(&id).unwrap().source = Some(Encoded { bytes, restored: OnceCell::new(), idle: Cell::new(false) });
        });
    }
    id
}

// Only immutable codec output can be recovered. A canvas, an unencoded
// bitmap or a restored image never loses its authoritative pixels.
pub(crate) fn uploaded(id: u32) {
    SURFACES.with_borrow_mut(|s| {
        if let Some(surface) = s.get_mut(&id) {
            if surface.source.is_some() && surface.canvas.is_none() {
                surface.data = Vec::new();
            }
        }
    });
}

/// Drop the pixels of images that nobody has looked at since the last call. A model's file often has more
/// textures than a page ever shows, and three.js decodes them all.
pub fn trim() {
    SURFACES.with_borrow_mut(|s| {
        for surface in s.values_mut().filter(|s| s.canvas.is_none()) {
            let Some(source) = &mut surface.source else { continue };
            if source.idle.replace(true) {
                source.restored = OnceCell::new();
                surface.data = Vec::new();
            }
        }
    });
}

/// Images and canvases, and what they hold in bytes: decoded, encoded and drawn.
pub fn usage() -> [u64; 5] {
    SURFACES.with_borrow(|s| {
        let mut sum = [0; 5];
        for surface in s.values() {
            if surface.canvas.is_some() {
                sum[3] += 1;
                sum[4] += surface.data.capacity() as u64;
                continue;
            }
            sum[0] += 1;
            sum[1] += surface.data.capacity() as u64;
            if let Some(source) = &surface.source {
                sum[1] += source.restored.get().map_or(0, Vec::capacity) as u64;
                sum[2] += source.bytes.capacity() as u64;
            }
        }
        sum
    })
}

pub fn release(id: u32) {
    SURFACES.with(|s| s.borrow_mut().remove(&id));
    PATHS.with(|p| p.borrow_mut().remove(&id));
    GRADIENTS.with(|g| g.borrow_mut().remove(&id));
    PATTERNS.with(|p| p.borrow_mut().remove(&id));
}

pub fn reset() {
    SURFACES.with(|s| s.borrow_mut().clear());
    PATHS.with(|p| p.borrow_mut().clear());
    GRADIENTS.with(|g| g.borrow_mut().clear());
    PATTERNS.with(|p| p.borrow_mut().clear());
}

pub fn with_canvas<R>(id: u32, f: impl FnOnce(&mut Canvas, &mut Vec<u8>) -> R) -> Option<R> {
    SURFACES.with(|s| {
        let mut s = s.borrow_mut();
        let surf = s.get_mut(&id)?;
        let canvas = surf.canvas.as_mut()?;
        let r = f(canvas, &mut surf.data);
        if canvas.dirty {
            canvas.dirty = false;
            surf.version += 1;
        }
        Some(r)
    })
}

pub fn surface_size(id: u32) -> Option<(u32, u32)> {
    SURFACES.with(|s| s.borrow().get(&id).map(|s| (s.width, s.height)))
}

pub fn snapshot(id: u32) -> Option<(Vec<u8>, u32, u32)> {
    SURFACES.with(|s| {
        let s = s.borrow();
        let surf = s.get(&id)?;
        let pixels = surf.pixels();
        if pixels.is_empty() {
            return None;
        }
        Some((pixels.to_vec(), surf.width, surf.height))
    })
}

pub fn with_bitmap<R>(id: u32, f: impl FnOnce(&Bitmap) -> R) -> Option<R> {
    SURFACES.with(|s| {
        let s = s.borrow();
        let surf = s.get(&id)?;
        let pixels = surf.pixels();
        if pixels.is_empty() {
            return None;
        }
        Some(f(&Bitmap { width: surf.width, height: surf.height, stride: surf.width as usize * 4, data: pixels, version: surf.version }))
    })
}

pub fn bitmap_version(id: u32) -> Option<u64> {
    SURFACES.with(|s| s.borrow().get(&id).map(|s| s.version))
}
