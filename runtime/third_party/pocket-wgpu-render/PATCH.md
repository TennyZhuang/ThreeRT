# PocketJS DrawList renderer for ThreeRT

Source [pocket-wgpu-render at 72b7d9a](https://github.com/pocket-nexus/pocketjs/tree/72b7d9a8521b7e1aac55c9f1358853ded2076bce/devices/wgpu/pocket-wgpu-render), MIT (see LICENSE). Keep this revision in sync with runtime/Cargo.toml.

Only the native DrawList renderer is vendored. The upstream crate requires wgpu 25. Android and the scene renderer pass a shared device, queue and render targets to PocketJS. This port uses the workspace wgpu 31 API on those same resources. Other PocketJS crates use their pinned upstream implementations.
