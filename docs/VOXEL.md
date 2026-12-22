# Voxel engine on ThreeRT

A voxel game engine built around ThreeRT, for voxel games in general, measured on a destructible benchmark level. Where the engine needs something every game needs and ThreeRT lacks,
ThreeRT gets it first (through its own gate), then the engine continues.
This file holds the rule, the benchmark level, the voxel bodies and the design.

## The rule: what goes into ThreeRT, what stays in the engine

A missing capability goes into ThreeRT when both hold:

1. **General:** at least two different kinds of game need it, e.g. a voxel game and a Bistro-like open world. Not
   voxels only.
2. **A generic contract:** it takes the shape of material functions or per-instance data (WGSL bodies or data the game
   supplies, a feature bit that compiles it out where no scene uses it), not a voxel-specific field in the kernel.

Everything else stays in the engine layer. The rule guards against two failures: ThreeRT growing into a voxel-only
engine, and the engine forking its own renderer around ThreeRT's gaps.

ThreeRT items are pulled by the engine, not done up front: the engine's next step meets a gap, the gap becomes one
ThreeRT PR at its tier (R1 for new contracts: existing scenes byte-identical, perf smoke on Bistro, cost compiled in
but off), and the engine continues on main. Bistro stays ThreeRT's benchmark; the benchmark level (below) is the
engine's.

| Layer | Where | What |
|---|---|---|
| ThreeRT | `renderer/`, `packages/scene`, `packages/gameplay` | Generic contracts the engine plugs into: procedural geometry, instancing, incremental structure, physics and scene queries, dynamic emission, world data outside the game state |
| Voxel engine | `renderer/voxel-core` (a Rust crate with no GPU, file system or threads: it builds for wasm32, as players run the game in the browser), `renderer/src/voxel.rs` (its adapter: reads the files, hands its meshes and data to the world through ThreeRT's contracts), `packages/voxel` (the game API) | Voxel storage, the voxel intersection body, edits (carve, paint, explosions), connectivity splits, the voxel collision shape, `.vox` import and voxelization |
| Games | `games/` | The benchmark level first, other voxel games after |

## The benchmark level

A destructible voxel world of our own, at the scale and feature set of the large destructible voxel sandboxes shipped
today, built from CC0 `.vox` content and procedural generation. Its lines:

- **Scale:** about 250 × 25 × 250 m at 10 cm, ~0.5 billion voxels in thousands of objects.
- **Frame:** along a scripted camera path at the 0.5 floor, frame start p95 ≤ 16.7 ms.
- **Destruction:** a large explosion (tens of thousands of voxels carved, the pieces split into bodies) with no frame
  over 50 ms (bench-hitches); about a hundred debris bodies at once within the frame budget.
- **Quality:** ΔE ≤ 3 and SSIM ≥ 0.9 against our offline render, overall and by region (ThreeRT's own target); no
  visible ghosting in motion (within the bench-ghosting limits). Emissive voxels light their surroundings, no seam
  leaks light, every voxel shows its own colour (below).
- **Memory:** ≤ 2 GB per level, the BLASes, triangle data and procedural data together (`tri_blas_mb`, `tri_data_mb`,
  `proc_blas_mb`, `proc_data_mb`); the benchmark level is accepted against it. Today: as meshes 516 MB (BLASes 256.4,
  data 259.6), as region boxes 267 MB. (The BLASes at what their builds allocate: since 2026-12-02 the build's meshes
  are held compacted, docs/RUNTIME.md "The scene's triangles", which this level has not been measured with.) If
  destruction's pieces or more content bring it near, compressed attributes and LOD come forward.
- **Features:** fire, smoke, water, vehicles, joints, ropes; a game API over voxel edits, bodies, joints, lights,
  scene queries and effects.

What the look must deliver, each a measured figure (targets):

- **Lighting:** the live frame against our offline render of the same view: ΔE ≤ 3 and SSIM ≥ 0.9, overall and per
  region, on the camera path's keys.
- **Emissive voxels light their surroundings:** with the lamps light-sampled, the ground and walls within a
  few metres of a lamp at night against the offline render, by region; and the same region with the lamp's voxels
  turned off reads darker (the emission reaches them, not only the camera).
- **No light leaks:** a closed room of the level (a building's storey with its door and windows shut) reads black
  inside under the sun, in the live frame and offline; a mesh's T-junctions (greedy meshing) must not let light
  through: the room's mean against 0, and the count of pixels above the noise floor.
- **Per-voxel colour:** every voxel shows its own palette entry, at any box granularity or as a mesh: a single-voxel
  checker against its reference (layer A `voxel/*` today), and the level's renders across representations (measured:
  ΔE 0.21, SSIM 0.997 mesh against boxes).
- **Frame time under destruction:** the frame of an explosion ≤ 50 ms; while destruction goes on (several explosions
  a second), frame start p95 ≤ 16.7 ms.

The level today, `games/voxel-level`:

- **Plan and voxels apart.** `plan.ts` decides from a seed where everything is (no voxels); `tools/voxel-level/
  generate.ts` builds each distinct geometry's voxels into an asset file (`assets/voxel/level/s<seed>v<version>-<granularity>/`,
  in the machine's asset store, not the repo); `level.game.ts` places the objects from the same plan and names the files,
  so the voxels never pass through the scene runtime. `scripts/setup.ts` generates the region-box level when it is
  missing.
- **Contents** (seed 1): terrain on bedrock in 1600 tiles of 64 × 64 voxels (hills, a grid of roads with sidewalks
  and road lines), 172 buildings of 2–7 storeys (each four objects: shell with recessed windows and a door, floors with
  a stairwell, interior walls, a flat or pitched roof), 1884 props (900 trees, 439 parked cars, 172 crates, 172
  barrels, 144 lamp posts, 57 benches; 14 geometries, one per kind and variant, shared). Four ground strips run from
  the level's edge to the horizon (outside it only: its valleys lie below the edge height).
- **Numbers** (seed 1): 4172 objects, 2230 distinct geometries (one file each: the plan names geometries alike the same,
  `buildingGeometry` and `tileGeometry`; until 2026-11-09, 2302 files of which 72 were duplicates), 514.8 M voxels in
  1.32 M bricks; **440.6 k bricks exposed** (a voxel with an empty face neighbour; terrain judged against the whole
  level's ground), **888.7 k full** (bedrock and deep ground: they count toward the total, hardly toward tracing);
  261.5 MB of voxel data (262 MB of region-box files). Boxes: 1.32 M per brick, 46.9 k per 32³ region, 4172 per object,
  all from the same data (`--granularity`, every object). Generated in ~4 s per granularity on the M5 Pro; loaded in
  ~0.7 s.
- **Version 2** (`LEVEL_VERSION` in plan.ts, its own asset directories, so checkouts of version
  1 keep their files): everything hangs together by voxel faces. Before, a pitched roof's steps touched each other and
  the walls by edges only (59–83 loose strips a roof), and tree crowns held single loose voxels: 4,552 groups of
  247,430 voxels joined to nothing. Roof steps are three voxels deep and props are one connected piece now. 515.3 M
  voxels in 1.32 M bricks (442.2 k exposed), 262.4 MB; 13,231,484 triangles.
- **Camera path** (`cameraPath`): 60 s from eye height down a street, along an avenue, over the rooftops, out to the
  whole level; its heights follow the ground.
- **Lighting:** sun and sky; at night the lamps, their voxels emitters on the native mesh route.

### Voxel bodies

The level collides and what comes loose is a rigid body. Code: `renderer/physics-core` (`Shape::Voxels`,
`Physics::edit_voxels`), `renderer/voxel-core` (`Edit::cleared`, `Level::take`), `renderer/src/voxel.rs` (the
level's colliders, the bodies). First what the CPU costs on its own (this Mac, release builds), then the level on
the GPU ("Measured on the GPU" below).

**The shape** is parry's `Voxels` (8³ chunks, a byte a cell, each cell knowing its neighbours), for the fixed
level and for the moving parts. Measured against the others on Rapier (`physics-core/examples/voxel_shapes.rs`: a
ground of 427 k cells of 0.1 m; pieces of 6³ cells with holes, about 200 solid):

| the fixed ground | build | memory | an edit of 2,080 cells |
| --- | --- | --- | --- |
| voxels | 26 ms | 1.3 MiB | 0.10 ms, in place |
| a compound of boxes (cells merged greedily) | 2.9 ms | 0.3 MiB | 3.7 ms: the object built again |
| a triangle mesh of the faces | 107 ms | 53.7 MiB | 105 ms: built again |

| 100 pieces dropped in a heap: moving / fixed | a tick while they fall: mean, worst | asleep after 15 s |
| --- | --- | --- |
| voxels / voxels | 1.38, 4.7 ms | 100 |
| boxes / voxels | 1.66, 5.9 ms | 98 |
| hull / voxels | 0.44, 2.4 ms | 29 |
| voxels / triangle mesh | – | 0: all fell through the ground |
| boxes / boxes | 0.46, 1.5 ms | 94 |

Voxels against voxels: 400 pieces 7.1 ms a tick while they fall (at worst 19), 1,000 pieces 22.6 ms (52); asleep,
0. The same bits natively and in wasm32.

**On several threads.** Natively the world is stepped by Rapier's parallel solver with `enhanced-determinism`
(physics-core's `parallel`; the renderer's native build has it on, in a pool of the physics' own: 4 threads, or the
machine's performance cores when fewer; `THREERT_PHYSICS_THREADS` sets another count, 1 is sequential). wasm32 is
sequential. The same heaps, a tick while they fall, mean and worst, ms:

| pieces | sequential | 2 threads | 4 | 8 | 15 |
| --- | --- | --- | --- | --- | --- |
| 10 | 0.10, 0.99 | 0.08, 0.42 | 0.08, 0.41 | 0.09, 0.48 | 0.08, 0.59 |
| 100 | 1.24, 3.84 | 0.74, 2.27 | 0.49, 1.71 | 0.47, 2.08 | 0.51, 2.04 |
| 400 | 6.69, 17.75 | 3.72, 9.26 | 2.25, 6.12 | 1.68, 5.32 | 1.52, 6.58 |
| 1,000 | 20.48, 50.81 | – | 6.27, 15.44 | 4.29, 12.76 | 3.66, 13.67 |

Each row ends in the same bits at every thread count and sequentially (a hash of every piece's pose and velocity
after 900 ticks). **That the result does not depend on the thread count is what we checked ourselves, and this is
how far:**

- On this machine (M5 Pro, 15 cores), at 1, 2, 4, 8 and 15 threads: the determinism check's script and its 1,500
  random worlds (hulls, bodies of several colliders, joints with limits and motors, CCD on a triangle mesh with
  kinematic bodies and queries, voxel lumps on voxel ground with edits: each a few to a few dozen bodies, 90
  ticks); heaps of 10, 100, 400 and 1,000 voxel pieces on voxel ground, 900 ticks; 20,000 random voxel worlds
  without a panic.
- In CI (Linux, x86-64), on every change to the physics: the script and the 1,500 worlds at 2 and 4 threads
  against the sequential native build, which is held to wasm32 and to the recorded hashes
  (`tools/physics-determinism.ts`: native parallel = native sequential = wasm32 = recorded).
- The renderer's own build, stepped as it steps (on the physics' own threads): the script, the 1,500 worlds and
  the voxel adapter's script at 1, 2, 4 and 8 threads; the benchmark level run twice through explosions, the 30 m
  cut and a crater gives the level and physics hashes the sequential build gave; the same bodies moving in every
  frame of four destruction scenarios, sequential against 4 threads.
- **Not checked**: other machines and other CPU families at thread counts beyond these (Rapier promises it; it also
  promised the cross-platform bits that needed a patch to glamx); worlds with joints and thousands of bodies at once
  (the worlds with joints here are small; the large ones have no joints); long runs (minutes) of large heaps.

(Rapier's contact recycling stays on: with it off a heap of 400 pieces does not come to rest, 79 asleep after
15 s.)

**The parallel step can hang, and what the renderer does about it.** Rapier 0.36.1 hands the broad phase's tree
optimisation to `rayon::spawn` and waits for it with a blocking `recv`. Stepped on a pool's worker (which is how
the renderer steps, and how Rapier's own `configure_thread_pool` does) the job sits on the stepping worker's own
deque, and if every other worker happens to be falling asleep at that instant none takes it: the step never
returns. It needs steps microseconds apart (ticks back to back: a catch-up, an offline settle, a fuzz); a world of
six bodies stepped back to back hangs after 30,000 to 500,000 steps, the review's fuzz in one run of fifty. The
renderer's wait for a step therefore injects an empty job into the pool every 0.5 ms until the step is back
(`renderer/src/physics.rs` `in_pool`): a worker wakes for it and takes the stranded job on its way. Neither crate
is patched. `renderer/examples/physics_fuzz.rs` is the check (CPU only, with a watchdog): 500 fuzz runs in a row, 20 of the
many-bodies variant and 26 million back-to-back steps without a hang; with the kick off the back-to-back world
hangs in three runs of three.

**The level's colliders.** Every object gets a fixed collider at load; an edit takes out the cells the object lost
(`Edit::cleared`: by the cells, not by the object's size). A collider holds the object's cells within 4 of a cell
that is not solid, a shell; an edit brings in the cells it bared, the neighbouring terrain tiles' too. On the
benchmark level (4,172 objects; 515 M solid cells, 480 M of them the terrain's 1,600 tiles down to the bedrock):

| colliders of | cells | build | memory |
| --- | --- | --- | --- |
| every solid cell | 515.3 M | 26.0 s | 1,279 MiB |
| the shell | 61.6 M | 6.9 s (finding the cells 2.3) | 455 MiB |
| the shell, objects of one file sharing a shape until one is edited | 61.6 M | **5.4 s** (finding the cells 2.1) | **303 MiB** |

A collider holds its object's own cells and stands by the object's placement, so the 2,572 objects that are no
terrain, which come from 630 files, have 630 shapes between them (`physics_core::SharedVoxels`); an edit gives the
edited object cells of its own. What is left is the terrain: 1,600 tiles, whose shells depend on their neighbours,
a shape each. Natively this is a fixed cost of a level of this size ("Open").

**An edit on the level, on the CPU** (`voxel.rs` `voxel_level_physics`; at the foot of the largest building part):

| edit | voxels | all | carve | colliders | meshes | parts and bodies |
| --- | --- | --- | --- | --- | --- | --- |
| explosion, 0.5 m | 296 | 5.1 ms | 0.13 | 0.89 | 4.00 | – |
| 1 m | 2,857 | 6.3 ms | 0.27 | 1.33 | 4.72 | – |
| 2 m | 19,919 | 9.0 ms | 0.64 | 2.54 | 5.76 | – |
| 4 m | 144,344 | 19.8 ms | 2.96 | 8.50 | 8.27 | – |
| the cut of 30 x 30 m, 1 m thick | 577,519 | 124 ms | 25.2 | 43.1 | 42.4 | 12.5: six bodies of 112,889 voxels, the largest 95,694 |

After the cut the physics steps in 0.17 ms a frame (p95 0.44; a frame's physics at worst 2.7 ms) while the parts
fall and land, all six sleep within five seconds, and then it is 0. In step 6 the same cut cost 26–28 ms a frame for as long as the building fell (its
vertices written again every frame); now a part moves by its transform.

**A body**: its grid in its own space, a mass from its voxels (a density per palette entry: by hardness 900 / 1,800 /
2,400 / 7,800 kg/m³ unless the entry names one), drawn by driven objects. A carve reaches it through its pose; what
is cut off is a body of its own. At most 300 at once (`maxBodies`; the number is measured, below). At the cap a
new part takes the place of the body that matters least: asleep before awake, then the fewest voxels, then the
oldest, and never one the same edit carved or made (a body being cut keeps its larger part and its id; its chips do
not push out the bodies the same cut is going through). It does so only if that body has no more voxels than the
part; else the part itself is debris. A settled body stays a body.

**Measured on the GPU** (this Mac, M5 Pro; hardware traversal unless said; the benchmark level at 1280 x 720 at
0.5, in lockstep at 1 / 60 s; `games/voxel-level/level-destruction.game.ts`'s scenarios; a frame's GPU time is
5.2–5.7 ms throughout, its trace 1.8 ms).

| | the edit's frame, CPU | frames after it, CPU p50 / p95 | physics step | bodies |
| --- | --- | --- | --- | --- |
| a still level | – | 5.3 ms | 0.01 ms | 0 |
| explosions of 1, 2, 4 m (`singles`) | 10.5, 10.4, **18.4 ms** | 5.2 ms | – | 0 |
| a 4 m crater in open ground (140,785 voxels) | **21.9 ms** | 5.2 ms | – | 0 |
| the cut of 30 x 30 m (`fell`: 46,469 voxels, 20 parts) | 116.7 ms | **5.3–5.5 / 8.1 ms, none over 16.7** | p50 0.28, at worst 0.52 ms | 20 (the largest 32,680 voxels); 17 asleep after 9.5 s |
| eight trees cut at the trunk (`topple`) | 6.9–14.9 ms | 5.5–7.2 / 8.7 ms | 2.25 ms while five crowns move | 5 (10,616–18,894 voxels); four asleep 5–6 s after the last cut, the fifth after 10 s (the CPU's run of the same cuts) |
| 7 explosions a second for 10 s (`sustained`) | p50 9.2, p95 13.4 ms | – | at worst 1.35 ms | 2 |
| an explosion a frame for 60 s (`endurance`) | – | 9–11 / 18 ms in the first 5 s, 5.2–5.5 after | p50 at most 4.4 ms | 9 from the fifth second to the end |

The cut's 116.7 ms: the level's carve 21.6, its colliders 15.3, its meshes 5.3, the parts' meshes and bodies 27.8,
the scene's commit of the new meshes 37.7, the physics' first step 5.6. In step 6 the same fall cost 26–28 ms a
frame for as long as it lasted. The level's load is 10.7 s to the first frame with the colliders and 5.5 s without
(`physics: false`).

**How many bodies a frame holds, and the cap.** `shatter-dense`: the cut of `fell`, then 120 cuts 0.2 m thick half a
metre apart, twenty a second, through what fell: slabs, then columns of buildings, tens to thousands of voxels
each, in one heap, more than 500 of them. **The default configuration** (the parallel solver on 4 threads) with
the default cap of 300: the count reaches 300 and stays there to the end of the run. Frames without an edit, by the
bodies that moved in them (physics step and the frame's CPU time, p50 / p95; two runs, the same bodies in every
frame, the second's figures in brackets):

| bodies moving | frames | physics step | frame CPU | frames over 16.7 ms |
| --- | --- | --- | --- | --- |
| 0–49 | 661 | 0.36 / 0.77 ms | 5.7 / 7.8 ms | 0 |
| 50–99 | 66 | 1.97 / 3.20 | 7.4 / 9.6 | 0 |
| 100–149 | 78 | 3.30 / 4.64 | 8.1 / 10.2 | 1 (a step of 0.8 ms) |
| 150–199 | 63 | 1.15 / 4.75 | 6.9 / 9.8 | 0 |
| 200–249 | 123 | 1.85 / 5.12 | 8.0 / 9.9 | 0 |
| 250–299 (every body of the cap in the air or landing) | 103 | 5.92 / 7.71 (6.18 / 8.23) | 10.7 / 12.8 (10.9 / 13.2) | 0 (0) |

**No frame of 1,094 is over 16.7 ms on account of the physics** in either run (each has one stray, 17.9 and 17.2
ms, with a step under 1 ms). That is why the cap is 300. With a cap of 400 the count holds too, and with every body
in the air a frame is 13.1–13.2 ms at the median and 14.9–16.0 at p95, but in two runs of four a few frames go over
(2 and 3 of 1,094, 17.0–19.3 ms, with 320–400 moving); with 512, 16.3 ms at the median and 5 of 22 such frames over.

The same scenario with the cap at 512, sequential (`THREERT_PHYSICS_THREADS=1`) against the default's 4 threads:

| bodies moving | frames | step, sequential | frame CPU, sequential | over 16.7 ms | step, 4 threads | frame CPU, 4 threads | over 16.7 ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50–99 | 51 | 5.02 / 7.89 ms | 9.2 / 12.1 ms | 1 | 2.10 / 2.96 ms | 7.5 / 9.0 ms | 1 |
| 100–149 | 41 | 10.15 / 14.03 | 14.2 / 17.7 | 9 | 3.45 / 4.55 | 8.4 / 9.3 | 0 |
| 200–249 | 8 | 17.46 / 18.57 | 21.7 / 22.2 | 8 | 5.65 / 5.75 | 9.5 / 11.5 | 0 |
| 300–349 | 6 | 21.01 / 21.08 | 24.9 / 25.3 | 6 | 6.07 / 6.51 | 10.1 / 10.3 | 0 |
| 450–499 | 46 | 35.38 / 39.61 | 39.4 / 43.6 | 46 | 10.41 / 11.99 | 14.7 / 17.1 | 5 |
| 500–549 | 22 | 41.24 / 42.94 | 45.2 / 47.3 | 22 | 12.37 / 13.01 | 16.4 / 18.0 | 6 |

**The number of bodies moving at once at which 60 fps is lost: on one thread about a hundred** (from 150 every
frame is over); **on 4 threads about 450–500.** What takes the frame is Rapier's step (placing the parts is at most
0.17 ms, the scene's commit about 2 ms, the GPU's frame does not change). The bodies and the bodies that moved are
the same in every frame, sequential and parallel (and at 8 threads, which bring the step no gain on the frame).
With few bodies the pool costs nothing that shows: `fell` (20 bodies) steps in 0.18–0.35 ms a frame either way,
hello world in 0.03 ms. **With the parallel solver off the cap to set is 128** (`maxBodies: 128`): sequentially,
with all 128 moving, a frame is 12.1 ms at the median and 7 frames of 1,095 are over 16.7 ms (the worst 22.0): about
at the frame. A cut through the heap is itself a frame of 19–21 ms (p50; p95 32–36 ms) on 4 threads and 26–35 ms
(p95 44–59 ms) on one: it carves, splits and meshes again every body it meets, and the frame's step is in it.

**Under software traversal** (`THREERT_HWRT=0`: bodies are units; not optimised): no rebuild, the parts added and
moved in place (records 10,459 to 10,503 for the 20 bodies of `fell`), the loop guard's count 0; the same bodies
asleep at the same frames as under hardware traversal. Explosions of 1, 2, 4 m: 8.4, 8.6, 18.6 ms; the cut's frame
194 ms (the parts' trees are built on the CPU: the commit is 117 ms of it); after it a frame's CPU p50 8.1, p95
9.1 ms, none over 16.7 ms; a frame's GPU 7.5–8.1 ms (trace 4.2–4.6).

### Voxel bodies as objects

A loose part is, to scene code, an object: `voxelBodies()` returns `VoxelBody` objects (`@threert/voxel`, an
`Object3D`), the same object for the same body as long as it is; `voxelBody(id)` and a physics hit (`hit.object`) give
it too (the level itself stays `engineColliders`).

- **What it has**: the physics methods every body has, same names and units as a `Mesh` with `physics`
  (`applyImpulse`, `applyForce`, `setLinearVelocity`, `getLinearVelocity`, `sleeping`, ...), sent to the engine at
  once (the body exists: no sync to wait for); `position` / `quaternion` / `rotation` read from the engine (writes do
  not move it); `physics` read-only (`{ type: "dynamic", mass }`); `paint`, `addVoxels`, `carve` of that body alone.
- **Contacts**: a "contactstart" / "contactend" listener turns its collider's reports on; contacts arrive as for any
  body, on both objects with `other` (the level is `engineColliders`: a contact with a collider on no body was
  dropped before, for scene objects too), and in the scene's "contacts" batch. World handlers (`on`) are for the
  game's named events; a listener added in setup acts on the scene directly, as for ordinary bodies.
- **Joints**: `FixedJoint`, `HingeJoint`, ... between voxel objects, or a voxel object and a scene object with
  `physics`: the binding takes a voxel object's engine body (anchors in its own frame, unscaled). Removing a body
  removes its joints in the engine.
- **When it stops being one**: cut, the part that keeps the body keeps the object; retired for the cap, carved away
  or fallen out of the world, it is `gone` (`goneReason`: "cap", "carved", "fell") with a "gone" event at the frame's
  events, and its calls do nothing. A level edit looks at the bodies again at once; a call on a body the engine took
  out before the objects noticed finds it gone then and does nothing either (it does not throw).
- **Contacts, kept straight** (the bridge): a pair's start is reported once, even when an edit takes the collider out
  and puts it back; a collider that goes (a body carved away, retired, removed) ends its pairs.
- **Refused**: scene code's own colliders on a voxel body (the engine edits and splits it by its cells, and weighs it
  by them); join a body of your own with a `FixedJoint`.
- **Paint, added voxels, mass**: paint from the world reaches bodies (their surface cells, as the level's paint);
  `addVoxels` fills the body's empty cells in the shape, at most 65,536 at once and 64 times that looked at, and only
  if the body stays within 2^21 cells (`MAX_BODY_CELLS`) spanning at most 1,024 cells a side and 2^25 in all
  (`MAX_BODY_SIDE`, `MAX_BODY_BOX`: its mesh is made over that box, at most 47 MB a redraw; one add 120 m out took
  2.4 GB before); the collider is edited first, and if anything is refused nothing changes. A part spanning more is
  debris, not a body; a body is never kept without its collider. A material outside the palette is refused. A body's
  mass, centre of mass and inertia are the sum of its cells, each a cube of its palette entry's density (the collider
  carries none). Step 8's `voxelImpulse` is kept, deprecated.

### Joints, the level's anchor and the blast

Engine-side physics the vehicles and ropes of (c2) stand on, each the standard structure where the engine's code did
otherwise (the user's decisions 1-4, 2026-11-12; the independent review of #31).

- **A joint's parameters change in place.** A hinge's or a slider's limits and motor, a rope's length: `needsUpdate`
  sends `joint_set` (physics-core `Physics::set_joint`), the same Rapier joint; its frames are not taken anew from the
  bodies' poses, its warm-started impulses are kept. Before, every change removed the joint and made it again (a motor
  set each frame remade it each frame). A change of its bodies, anchors or axis makes it anew; the engine refuses a
  `joint_set` that names any of them (the rule is the engine's, not only the binding's). A hinge's limits are
  re-centred through its first frame with libm (as when it is made: the platform's `sin_cos` of a non-zero centre is
  not on our path).
- **Joints to the level hold to the world's anchor.** One fixed engine body with no collider (made at load, at the
  origin, unturned), as engines give joints to the static world (Rapier's static colliders are on no body; a joint
  needs a body): a joint whose object is `engineColliders` holds to it (a rope tied to a wall), a point of it the same
  point of the world. The level's colliders stay static, on no body, as before: to queries and contacts the level has
  no body (`hit.object` is `engineColliders`, `hit.body` undefined). Scene code cannot move the anchor (`pose` refused);
  a query's `skip` of it skips nothing (it has no collider; the level's colliders are not a body's to skip). An earlier
  draft hung the level's colliders on the fixed body instead, which made Rapier sum the body's colliders' mass
  properties on every edit (O(colliders): a tick after a small carve grew from 0.03 to 1.2 ms over 64 to 10,000 level
  colliders, and an explosion's frame took 26 s before a special case hid it); with the anchor the tick after a carve
  is main's, flat (0.02-0.05 ms at 64 to 10,000 colliders), and no special case is left.
- **A joint belongs to the material at its anchor.** Each joint on a voxel body or on the level is held by the cell its
  anchor is in (or the nearest solid of its 26 neighbours): cut so that the cell is in a part cut off, the joint moves
  onto that part's body (the same joint, its anchor where it was in the world); the cell carved, in debris, or its body
  carved away whole, retired, fallen or taken out by the world (past its edge), the joint breaks. The engine reports
  both (`joint_changes`): a moved joint's `bodyA` (or `bodyB`) becomes the part's `VoxelBody` and its `anchorA` (or
  `anchorB`) the same point in the part's frame, so a rope drawn from them follows and a body of the joint made anew
  joins it to the part; a broken one has `joint.broken` true and a "broken" event (every joint of a batch is marked
  before any event is dispatched; a listener that throws does not stop the rest), and is not made again until it leaves
  the scene. The engine finds a body's joints on the body (Rapier's joint graph), a carve's joints by the cells it took
  (a level carve looks only at joints within a cell of what it cleared): costs go with what an edit touches, not with
  the joints in the world (40,000 joints moved with a cut part: 8-10 ms; before, 6 s and more).
- **The blast.** An explosion (`voxelExplode`, `voxelEdit` "explode") pushes every dynamic body
  within 3 radii (voxel bodies, the parts it just cut loose, scene code's bodies) away from its centre, through each
  one's centre of mass (no turn, as the industry's radial impulse by default):
  J = push x r x min(1, (r / d)²) x (1 - (d / 3r)²)² x A, with d the distance from the centre to the body's box (0
  inside) and A its box's cross-section across the direction. r is the radius the carve took (at most `MAX_RADIUS`, 128
  voxels: a 600 m explosion pushes as far as the 12.8 m one it carves). `push` defaults to 400 N s / m² per m of radius
  (a 1 m blast throws a 100 kg, 1 m crate whose face is 1 m away at 3.16 m/s), 0 to 10,000, 0 none; out of range
  refused before anything changes. A light, broad body flies faster than a heavy compact one (the impulse goes with
  area, not mass).
- **The debris' kick.** The parts an explosion itself cuts loose also leave at a speed of their own, whatever their
  mass: push x 0.02 m/s (8 m/s at the default push) x min(1, (r / d)²) x (1 - (d / 3r)²)², the same fall-off, added to
  the push's, a body's whole change at most 30 m/s (what the solver and CCD follow). A charge throws what it breaks off
  at a speed of the charge's (as in the Gurney model of fragments: set by the charge and what holds it, not by each
  fragment's size); by area
  alone a 1 m³ chunk of stone (2,400 kg) took 0.1 m/s and stayed where it was cut. `push` 0: neither. On the
  benchmark level (measured 2026-11-12 with the fire bench since removed, `topple` and `sustained`, against the push alone): a
  tree a 0.6 m explosion cuts loose leaves at 6.5-8.2 m/s (0.2-4.7), a part of a wall a 1 m one cuts loose at 7.9
  (0.75-1.24; the run's top speed 7.9 for 3.06); frame times within run-to-run spread. The level's 4 m explosions (the
  crater on the road, the wall spots of `singles`) cut nothing loose: there is no debris for them to kick. Only +, -, x, /
  and square roots: the same bits natively, in parallel and in wasm32. **Not shielded** (decision 4): a body behind a
  wall is pushed too; one voxel ray per body would shield.

Checks: physics-core `joints_change_in_place`, `a_blast_pushes_by_area_and_distance`,
`a_blast_kicks_its_debris_whatever_their_mass`, `a_bodys_joints_are_its_own`, `the_anchor_and_the_engines_joints`; the
renderer's `the_level_has_an_anchor_that_joints_hold_to`, `joints_follow_the_cells_their_anchors_are_in`,
`an_explosion_pushes_the_bodies_near_it`, `an_explosion_kicks_its_debris_and_reaches_what_it_carves`; the binding's
joint, moved and broken-joint tests (the engine faked), and test-render's `voxel/joint-moved` and
`voxel/joint-moved-body` (the binding on the real engine); recorded hashes with a blast, its kick and an in-place joint
change (physics-core's script) and with a pushing explosion and one that cuts a body in two (the voxel bodies' script):
native = parallel = wasm32 = recorded; `physics_fuzz` with `joint_set` (and refused fields), joints to the level, the
anchor among every call's bodies (`pose` refused, the anchor checked unmoved), the joint reports and pushes (sane and
wild).

### Where the engine works round its dependencies

Each is a way round a fault or a gap of Rapier 0.36.1, parry 0.31.1, glamx 0.3.1 or rayon 1.12, in our code (no
crate is patched but glamx and parry3d, in `renderer/third_party`). When a new release comes, this says what can go.

| What | Way round | Where | It can go when | How to tell |
| --- | --- | --- | --- | --- |
| The parallel step can hang: Rapier joins its deferred BVH pass with a blocking `recv` on a pool worker, and rayon does not promise another worker takes the job | the wait for a step injects an empty job into the pool every 0.5 ms (`THREERT_PHYSICS_KICK=off` waits without) | `renderer/src/physics.rs` `in_pool` | Rapier joins that pass without blocking a worker (or runs it inline) | `cargo run --release --example physics_fuzz -- --runs 0 --stress 10000000` with `THREERT_PHYSICS_KICK=off`: no hang (today it hangs within 10⁵–10⁶ steps); then delete `in_pool`'s kick |
| A ball on voxels panics the solver ("stale ContactRef manifold ordinal"): parry's voxels-ball contact keeps no workspace, so Rapier takes the pair for a simple one | the pair goes through parry's general voxels-shape function (a query dispatcher) | `renderer/physics-core/src/world.rs` `VoxelsWithBalls` | parry's voxels-ball contact keeps a workspace (or Rapier stops deciding by it) | take the dispatcher out and run `check::cases` (its voxel kind), `voxel_worlds_never_panic` (20,000 worlds, ignored: `-- --ignored`) and `random_calls_on_voxel_shapes_never_panic`: none panics |
| parry's ray misses voxels when it lies on a lattice plane and runs along it (8-22 % of rays straight down on a plane: a solid cell's box is asked for the hit again, and a ray in its face's plane grazes it) | **fixed at the source**: parry's chunk walk takes a solid cell as hit where the ray entered it (2026-11-12; the world's own walk is gone, every ray goes through Rapier's query) | `renderer/third_party/parry3d` (`PATCH.md`: `ray_voxels.rs` only), `[patch.crates-io]` in the three manifests | a parry release has the fix (upstream report: `out/upstream/parry-voxel-ray/DRAFT.md`, not sent) and Rapier uses it | delete the copy and its patch lines; `rays_at_voxel_shapes` (brute force, the lattice's planes, 0 misses) and the recorded hashes hold |
| parry's `Voxels::voxels()` leaves cells out: it takes its range from the shape's box in metres, and f32 rounding can drop a layer (one cell at (-1000, 9, -673) of 0.1 m is listed as none; found by the fuzz, a body's count 29 short) | the world lists a shape's cells over its exact `domain()` (`voxels_in_range`) | `world.rs` `listed` | `Voxels::voxels()` takes its range as `domain()` does (from voxel centres) | `every_voxel_is_listed` with `voxels()` in place of `listed` |
| A voxel shape edited where it sits (`shape_mut`) leaves stale recycled contacts on pairs that do not move | `edit_voxels` takes the collider out and puts it back under the same id | `world.rs` `Physics::edit_voxels` | Rapier refreshes a collider's manifolds when its shape is edited in place | `voxel_shapes_are_edited` and the voxel fuzz with the edit done through `shape_mut` |
| glamx's eigen decomposition calls the platform's `acos` / `cos` when `std` is in the crate graph: other bits natively than in wasm32 | the three calls through `simba`'s libm, by name | `renderer/third_party/glamx` (`PATCH.md`), `[patch.crates-io]` in both manifests | a glamx release has the fix (dimforge/glamx #9, #10) and Rapier uses it | delete the copy and the patch tables; `tools/physics-determinism.ts` (its "std in the crate graph" run) and the recorded hashes hold |
| Rapier takes the sine and cosine of a hinge's limits' centre with the platform's methods (0.024 % of angles differ in the last bit between macOS and wasm32) | limits reach Rapier centred, [−h, h], and the centre turns the first body's joint frame | `world.rs` `Physics::add_joint` | Rapier computes them with libm under `enhanced-determinism` (dimforge/rapier #1054 lists such calls) | `revolute_limits_off_centre` and `tools/physics-determinism.ts` (cases with joints) with the limits passed as given |

## Design

Where it runs (the user, 2026-11-10):

- The GPU render farm (`/play`) only makes images for agents authoring in GPU-less sandboxes; nothing is streamed.
- Players play in the browser, the client running the game (most likely #27's `web/`); native apps come later.
- How (the user, 2026-11-10; docs/RUNTIME.md "The runtime's shape"): the Rust engine compiled to wasm, with the
  gameplay TypeScript in the browser's own JS engine calling its exports (layout C). Natively the script engine stays
  QuickJS, and nothing depends on a JIT. Scripts are three.js-style; Rust owns the scene, the physics and the voxels;
  commands, poses, events and queries are the four channels between them. In a real browser so far: the physics
  hello world (Chrome, 2026-11-11; docs/RUNTIME.md "The engine in a browser"). The voxel level has not run in one.
- So voxel editing, meshing and physics (Rapier) build for wasm (`wasm32-unknown-unknown`: no wgpu, no file system,
  threads optional), and the browser has no ray queries (WebGPU): it renders with the engine's own kernel under
  software traversal. There a chunk's mesh and a piece of debris are units (a tree of their own under a top tree;
  docs/RUNTIME.md "Software traversal with units"), so that an edit rewrites the chunks it
  touched and not the scene (in a session and in a browser; an offline render under software traversal flattens
  them, as before, and is byte for byte the reference render it was). Measured natively under software traversal
  (2026-11-11), live: the level's triangle data 310.9 MiB (flattened: 2,098), an explosion 2.5–4.5 ms in place
  (6.9–7.9 s), and a still frame's trace 7.85 ms where the flattened level's is 4.58 (the chunks' boxes overlap; the
  top tree is not tuned yet).
- The triangle route's output renders in `web/` as it is: standard meshes or glTF with palette materials, each voxel's
  colour as vertex colours, nothing that needs WGSL. Procedural boxes (a geometry function in WGSL) are native only.

- **Data:**
  - 10 cm voxels.
  - Each object is a set of sparse 8³ bricks: a 64-byte occupancy mask per brick plus 1 byte of material per voxel
    (palette per object), with a brick grid or 64-tree above it.
  - Static terrain uses the same format.
  - Objects have rigid transforms; dynamic objects own their bricks.
- **Intersection:**
  - The TLAS holds objects; the hardware does transforms and coarse culling.
  - Inside an object, a brick DDA with empty-space skipping.
  - Which split is fastest is the first experiment, on the benchmark level at the 0.5 floor. Candidates:
    1. one AABB per object;
    2. one AABB per 32³ region;
    3. one AABB per 8³ brick;
    4. a pure compute DDA over a world brick grid (deferred, 2026-11-10: the triangles trace 8× faster than the best
       box split with ray-tracing hardware, but the browser has no ray queries; the browser's way waits for the user's
       decision on a browser feasibility experiment);
    5. greedy-meshed triangles through the existing triangle path.
- **Lighting:** ThreeRT's own.
  - Path-traced direct light through the light tree.
  - The radiance cache for indirect light.
  - Reflections traced, not taken from the screen.
  - Emissive voxels as emitters.

  Against the dense-grid design this adds GI and reflections of off-screen geometry; it is judged against our
  offline render.
- **Edits** :
  - Explosions (by material hardness), cuts, paint and added voxels are engine operations, deterministic and in fixed
    point, so multiplayer replicates commands, not voxel data.
  - Connectivity: per world brick its components and their cells on the six faces, then a search over components;
    what reaches no anchor becomes a new object (a rigid body).
  - An edited object is meshed and uploaded again whole; by chunk is open.
- **Physics:**
  - Native, on the node, in ThreeRT's physics module (`renderer/physics-core`). The frame script's
    50 ms QuickJS budget cannot hold it: the engine owns the world and steps it at 1 / 60 s; a body moves its object's
    instance without the script; the script sets `physics` on objects, reads their poses when it wants them, and asks
    rays and shapes of the world.
  - physics-core and its bridge to scene objects build for wasm32. The same bits natively and in the browser on what
    is checked (a script, 1,000 random worlds, in physics-core's build and the renderer's), with Rapier's
    `enhanced-determinism` (1–5 % slower natively), a patched glamx and hinge limits handed over centred: Rapier's
    crates otherwise take some math functions from the platform (`renderer/third_party/glamx/PATCH.md`).
  - Game scripts cannot crash it: every number a call carries is bounded, and a body whose state goes non-finite is
    taken out of the world and reported (RUNTIME.md, Physics).
  - The voxel collision shape is the engine's: physics-core's `CustomShape` is where it plugs in.
  - The prototype is Rapier / Parry's `Voxels` shape (dynamic voxel bodies, `setVoxel` edits, since 2025). Whether to
    keep it or write our own (TGS substepping, grid contacts) is decided by its measured cost on the benchmark.
- **Assets:**
  - MagicaVoxel `.vox` via `dot_vox`.
  - glTF voxelized in a compute pass (triangle–box overlap).
  - Characters as rigid voxel parts per bone at first.
- **Gameplay and the cloud:**
  - Handlers write compact commands into `tx.state` ("explosion at p, radius r"), never voxel data.
  - Nodes apply them in order to their world data; the room log replays them for late joiners.
  - Bodies are synced by state. Where physics is authoritative (node or room) is decided at
    step V5.

## Voxel data (`packages/voxel`)

A voxel object is a `VoxelGrid`: sparse 8³ bricks, a byte per voxel (0 empty, 1..255 a palette entry, the index of the
`ProceduralMesh`'s material). `layout(granularity)` turns it into procedural geometry (docs/MATERIAL_FUNCTIONS.md,
"Geometry functions"):

- **Data** (32-bit words from the geometry's data start):

  | words | field |
  |---|---|
  | 0..3 | brick grid size bx, by, bz; voxel size (m) |
  | 4..6 | object-space corner of voxel (0, 0, 0) (the grid starts at the lowest brick, rounded down to a 32³ region) |
  | 7 | first word of the brick grid: bx · by · bz words, 0 = empty, k = brick record k − 1 |
  | 8 | first word of the brick records: per brick 16 words of occupancy (bit x + 8y + 64z), then a material word |
  | 9 | brick count |

  A brick's material word with bit 31 set is the material of every voxel in it (a uniform brick); otherwise it is the
  offset of 128 words holding a byte per voxel.
- **Boxes**: one per non-empty brick, one per non-empty 32³ region, or one for the object (`Granularity`). One layout
  serves all three: the geometry function walks only the bricks inside the box the ray entered.
- **`VOXEL_BRICKS`**: a DDA over the bricks of that box, then over the 8³ voxels of each non-empty brick, returning the
  entry face's normal, the voxel's palette entry as material and as `attr.x`. The voxel walk stops on its cells leaving
  the brick, not on the summed step times, which drift from the brick's exit time (that drift read neighbouring bits:
  phantom bricks). An axis the ray does not move along never bounds its hit test (entered at −∞, left at +∞): with
  the reciprocal's stand-in, axis-aligned rays missed every voxel (Bugbot; `voxel/shadow-axis`).
- **Files**: `parseVox` reads MagicaVoxel models and the palette (other chunks skipped; every length checked: a file may
  come from an untrusted game); `voxGrid` turns its z-up axes to y-up; `paletteMaterials` makes the palette materials.
  `tools/voxel-build.ts` writes a `.vox` file's models as procedural geometry assets for `fromAsset`, so a level's
  voxels never pass through the scene runtime.
- **Triangles**: `greedyMesh(grid, origin, solidOutside)` gives the object's exposed faces (a set voxel next to an empty
  one; `solidOutside` says what fills the space around it, e.g. a neighbouring terrain tile's ground), merged greedily
  per face plane into rectangles of one material, two triangles each, by material. It visits faces, not the volume:
  bricks buried in full bricks are skipped whole. Unit tests: the rectangles, cut back into voxel faces, are exactly
  the exposed faces with their materials, each once, facing out.
- **Native** (`renderer/voxel-core`): the same bricks and layout in Rust (`decode`,
  `layout`), binary greedy meshing (`greedy_mesh`: per axis each column's voxels as bits, faces a shift away; the same
  rectangles as `greedyMesh`, rows scanned in the same order), and the level (`Level`): objects placed in one world
  lattice (`Placement`), edits as shapes in fixed point (`Shape`; `carve` by hardness, `paint`, `add`), connectivity to
  the anchors (`Lattice`), loose parts falling tick by tick, a hash of it all. Integers throughout: the same on every
  machine. No GPU, file system or threads: CI builds it for `wasm32-unknown-unknown` and compares its edit script's
  hash with the native one. Scene code reaches it through `voxelLevel`, `voxelExplode`, `voxelCarve`, `voxelPaint`,
  `voxelAdd`, `voxelFrame`, `voxelHash` (packages/voxel `native.ts`; renderer/src/voxel.rs), so a level's voxels are
  loaded, edited and meshed in the renderer, never in the scene runtime.
- **Checks**: layer A `voxel/*` (both traversals) and `tools/unbiased-check.ts --scenes voxel` (tools/voxel-scene.ts).
