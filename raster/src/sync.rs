//! Per-renderer JSC binding for the retained raster world.
use crate::world::World;
use jsc::{Ctx, TypedArrayType, Value};
use std::cell::RefCell;

fn update(c: Ctx, args: &[Value], scene: &RefCell<World>) -> Option<usize> {
    let [packet] = args else { return None };
    if packet.typed_kind(c) != TypedArrayType::Float64 {
        return None;
    }
    let mut world = scene.try_borrow_mut().ok()?;
    let bytes = packet.bytes(c)?;
    // SAFETY: f64 has no invalid bit patterns. Reject misalignment and
    // partial elements. Neither this function nor World re-enters JSC while
    // the view is borrowed, and the world keeps no reference to the slice.
    let (prefix, values, tail) = unsafe { bytes.align_to_mut::<f64>() };
    if !prefix.is_empty() || !tail.is_empty() {
        return None;
    }
    world.project(values)
}

// Static editor geometry can change through a typed-array alias, with no
// version bump. Capture a small view once, then compare it byte for byte.
// No pointers into JSC are retained and no JS calls occur during the copy.
fn snapshot(c: Ctx, args: &[Value]) -> Option<Value> {
    let [array] = args else { return None };
    let kind = array.typed_kind(c);
    let raw = array.bytes(c)?;
    if raw.is_empty() || raw.len() > 1 << 20 {
        return None;
    }
    let data = raw.to_vec();
    Some(c.function(move |c, _, views| {
        let same = matches!(views, [v] if v.typed_kind(c) == kind &&
            v.bytes(c).is_some_and(|b| data.as_slice() == b));
        Ok(c.bool(same))
    }))
}

pub fn install(c: Ctx, raster: Value) {
    raster.set(
        c,
        "snapshot",
        c.function(|c, _, args| Ok(snapshot(c, args).unwrap_or_else(|| c.undefined()))),
    );
    raster.set(
        c,
        "createProjection",
        c.function(|c, _, _| {
            let world = RefCell::new(World::default());
            Ok(c.function(move |c, _, args| {
                let count = update(c, args, &world);
                Ok(c.num(count.map_or(-1., |n| n as f64)))
            }))
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_functions_own_separate_worlds() {
        let page = jsc::Context::new("raster-projection");
        let c = page.ctx();
        let raster = c.object();
        c.global().set(c, "raster", raster);
        install(c, raster);
        let test = r#"
          const a=raster.createProjection(),b=raster.createProjection();
          const p=new Float64Array(66).subarray(3);
          p[0]=p[1]=p[3]=p[6]=1;
          p[35+1]=3;p[35+7]=2;p[35+22]=1;p[35+26]=9;p[35+27]=1;
          if(a(p)!==1 || p[33]!==11) throw Error("packed input or output");
          p[1]=0;p[32]=0;p[7]=12;
          if(b(p)!==-1 || a(p)!==1 || p[33]!==23) throw Error("slot lifetime");
          if(a(new Uint8Array(400))!==-1 || a()!==-1) throw Error("wrong view");
          const t=new Int16Array([0,10,-2,0]);
          const sample=raster.snapshot(t.subarray(1,3));
          if(!sample(t.slice(1,3))||sample(t)||sample(new Uint16Array(t.buffer,2,2))||
             sample()||sample(null)||raster.snapshot({})||raster.snapshot(new Uint8Array(1048577)))
            throw Error("snapshot input");
          t[0]=4;
          if(!sample(t.subarray(1,3))) throw Error("unrelated bytes");
          new Uint8Array(t.buffer)[3]++;
          if(sample(t.subarray(1,3))) throw Error("aliased change");
          1;
        "#;
        assert_eq!(c.eval(test, "project.js").unwrap().to_num(c), 1.);
    }
}
