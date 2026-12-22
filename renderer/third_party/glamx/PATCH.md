# glamx 0.3.1, patched for ThreeRT

This is glamx 0.3.1 from crates.io (MIT OR Apache-2.0, the licenses beside this file) with one change, in
`src/eigen3.rs` (`SymmetricEigen3::eigenvalues`), and a lint allowed. `renderer/Cargo.toml` and `renderer/physics-core/Cargo.toml` use it
through `[patch.crates-io]`.

## Why

Rapier's physics must end in the same bits natively and in wasm32 (players run the game in the
browser, and commands are to be replayed). The principal axes of a body's inertia come from this eigen decomposition
whenever the inertia tensor is not diagonal (a convex hull, a body of several colliders), and it calls `r.acos()` and
`phi.cos()` with method syntax. On an `f32` that is the type's own method (the platform's libm) in every crate graph
that has `std` in it: glamx depends on num-traits, and any crate that turns on `num-traits/std` makes those methods
visible here, whatever glamx's own features are. Rapier's `enhanced-determinism` and building without `std` do not
reach it. Natively (macOS) and in wasm32 the eigenvalues then differ in the last bit: 48 of 1,000 random worlds ended
in other bits (`physics_core::check::cases`).

## What

- `acos` and the two `cos` are called through `simba::scalar::ComplexField` by name: libm's under simba's
  `libm_force` (which `enhanced-determinism` turns on), on every platform and in every crate graph.
- The five `powi(2)` are written as products (`powi` resolves to a multiplication with `std` and to `powf(x, 2.0)`
  without).

- `src/lib.rs` allows unused imports (as a path dependency the crate's warnings show).

## Upstream

The same finding and the same kind of change are open upstream, not merged or released when this copy was made
(2026-11-10):

- dimforge/glamx issue #9, "SymmetricEigen3::eigenvalues calls platform acos/cos in std builds, breaking
  enhanced-determinism": https://github.com/dimforge/glamx/issues/9
- dimforge/glamx pull request #10, "Route eigenvalue trigonometry through ComplexField under std":
  https://github.com/dimforge/glamx/pull/10
- dimforge/rapier issue #1054 lists about twenty more platform math calls in Rapier and parry 0.36.1 / 0.31.1; which
  of them our worlds reach, and what is done about each, is in the table below.

**Delete this copy and both `[patch.crates-io]` tables once a glamx release has the fix and Rapier uses it**; the
recorded hashes (`physics_core::check`) and `tools/physics-determinism.ts` say whether the release behaves the same.

## Every crate that is built must name the patch

`[patch.crates-io]` only takes effect in the manifest of the crate (or workspace root) that cargo is building: a
dependency's own `[patch]` is ignored. Today that is `renderer/Cargo.toml` and `renderer/physics-core/Cargo.toml`.
**Any new crate that depends on physics-core (the web build's wasm crate, a tool, a bench) must repeat it in its own
manifest**:

```toml
[patch.crates-io]
glamx = { path = "<path to>/renderer/third_party/glamx" }
```

Left out, nothing fails to build: the crate silently gets crates.io's glamx and, with `std` anywhere in its graph,
the platform's math functions again. What shows it is a test in that crate that steps physics-core's recorded script
and cases and compares the hashes, as the renderer's does (`renderer/src/physics.rs`,
`the_renderers_physics_steps_to_the_recorded_bits`):

```rust
use physics_core::check;
assert_eq!(check::script(600), check::EXPECTED);
assert_eq!(check::cases(), check::EXPECTED_CASES);
```

Every such **native** crate needs that test. Without the patch the renderer's fails: `f66d349c1eae947a` against the
recorded case hash. A crate built for wasm32 only (the web build) comes out right with or without the patch, because
there an f32's own `acos` / `cos` are Rust's port of libm, the same functions the patch calls by name (measured:
`renderer/examples/physics_bits.rs` gives the recorded hashes either way). It still names the patch, so the two
builds have one source, and `tools/physics-determinism.ts` checks its hashes against the recorded ones.

Nothing else differs from the published crate (`.github`, `.gitignore` and cargo's packaging files are left out).
To update: copy the new version here, apply the same change, run `node tools/physics-determinism.ts` and
`cargo test --release` in `renderer/physics-core` and `renderer`.

## Platform math calls against what our worlds reach

Read 2026-11-10 for Rapier 0.36.1, parry 0.31.1 and glamx 0.3.1.

| upstream item | call | on our path | what holds it |
| --- | --- | --- | --- |
| inertia diagonalization ("suspicious", no repro upstream) | glamx `eigen3.rs` acos, cos | **yes**: every convex hull and body of several colliders | patched (third_party/glamx); 48 of 1,000 worlds differed before; cases 0 and 1 |
| angular limits (2D repro) | `joint_constraint_helper.rs` sin_cos of the limits' centre, also the 3D line | **yes**: a hinge with limits | limits handed over centred, so the centre is 0 and exact (`add_joint`); case 2, `revolute_limits_off_centre` |
| BVH optimizer ("suspicious") | parry `bvh_optimize.rs` log2 | **yes**: the broad phase, every world | tested: the same subtree count with the platform's log2 and libm's for every collider count up to 80,000, on each platform the tests run on |
| arc geometry | parry `vector_ext.rs` `angle()` acos | no: its callers are a trimesh's pseudo normals (only with the `ORIENTED` / `FIX_INTERNAL_EDGES` flags) and arc generation | tested: a trimesh is built with no flags (`a_trimesh_has_no_pseudo_normals`); case 3 has a trimesh |
| revolute angle | `RevoluteJoint::angle()` asin | no: neither Rapier's solver nor we call it | |
| angular motor (2D repro) | `generic_joint_constraint_builder.rs` sin of a motor's target angle | no: the multibody path, and a position motor; ours are impulse joints with velocity motors (the impulse path's position motor uses simba's asin) | a position motor is not offered to games; adding one re-opens this |
| contact coefficients | `CoefficientCombineRule::Max` on ±0 | no: we never set a combine rule (the default averages, which IEEE defines) | |
| singular vectors | glamx `svd2.rs` | no: 2D | |
| deformation damping, elasticity, cloth bending, tear smoothing, plasticity, elastic cap, disk / tube geometry, rest angle (9 repros) | soft bodies | no: no soft body is made | |
| inverse kinematics | multibody | no | |
| missed tear | `parallel` and soft bodies | no | |
| Delaunay refinement, equal-key sorts ("suspicious") | soft bodies, spade | no (spade is not in our build) | |

Also read in the sources and not in upstream's list: a convex hull's feature lookup takes the sine and cosine of
one constant (tested equal to libm's); `Aabb::intersects_spiral` and the interval arithmetic under it have no
caller in our build; the remaining method-syntax calls are in 2D or test code. Case 3 of
`physics_core::check` (200 worlds: CCD on a trimesh, a kinematic body, fixed and ball joints, the answers of
queries) is the evidence for the rest of the path: 200 of 200 equal natively and in wasm32, both ways. A new
feature of the physics offered to games (soft bodies, position motors, multibody joints, another combine rule,
trimesh flags) is checked against this table first.
