//! Native raster renderer for the ThreeRT scene adapter. Shares the host
//! GPU, queue, timestamp stream and presentation surface with PocketJS.
use jsc::{Ctx, Value};

mod clusters;
mod world;
mod forward;
pub mod sync;

pub fn install(c: Ctx, native: Value) {
    let raster = c.object();
    native.set(c, "raster", raster);
    sync::install(c, raster);
    clusters::install(c, raster);
    forward::install(c, raster);
}
