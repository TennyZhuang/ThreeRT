# wgpu 31.0.1, patched for ThreeRT

See `../wgpu-core/PATCH.md` and `../wgpu-hal/PATCH.md`:
- per-entry `AccelerationStructureBuildMode`, `CommandEncoder::build_acceleration_structures_with_modes`,
  and native BLAS/TLAS size reporting. See [the port notes](../wgpu-core/PATCH.md#in-place-acceleration-structure-updates)
  for upstream attribution and the input contract.
- partial dirty-range TLAS updates (`src/api/tlas.rs`, `src/api/device.rs`, `src/backend/wgpu_core.rs`);
- display-compositor timed presentation (`Surface::supports_timed_present`, `Queue::present_after` in `src/api/surface.rs`,
  `src/api/queue.rs`, `src/dispatch.rs`, `src/backend/wgpu_core.rs`).
