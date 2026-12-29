# ThreeRT OpenXR for Android

Experimental standalone ARM64 player for Orbit Breaker. Package ID
`dev.threert.orbitxr`. It uses ThreeRT's JavaScriptCore host bindings,
WebGPU runtime, vendored wgpu Vulkan backend and Khronos OpenXR loader.
The APK has no web server, network permission, WebView or browser dependency.
This is a specific native host and demo, not a general WebXR implementation.

## Frame contract

The Android Activity hosts the OpenXR loader. The Rust render thread queries
the runtime's Vulkan extension names before ThreeRT allocates its process-wide
GPU. The Android HAL extension registration is opt-in. It checks the Vulkan
physical device, enabled extension names and minimum API version before
creating the XR session. The runtime must expose XR_KHR_vulkan_enable.

The runtime owns one double-width swapchain. Each frame locates both views
at predicted display time in LOCAL space, acquires and waits on one image,
and borrows it through wgpu-hal with external ownership. JavaScript receives
two poses and asymmetric FOVs, advances the simulation once, and draws two
scissored views. ThreeRT blits the canvas when the target usage differs.
The host waits for GPU completion before releasing and submitting two
projection subimages. This conservative synchronization and 1280-pixel
per-eye dimension cap favor bring-up over throughput. No multiview,
ray tracing, haptics or foveation in this prototype.

Pinch or hold the controller select button to fire. Bring tracked hands or
controllers together for a pulse. When no input ray is available, hold the
center reticle over a target. The hand ray is an estimate from wrist and
index joints. Support depends on the interaction profiles provided by the runtime.

## Reproduce the build

Use the repository's Node dependencies (`npm ci` at the root), JDK 17,
Android platform 35, Build Tools 35.0.1, NDK r27c, and Rust 1.100 with
`aarch64-linux-android`. Set ANDROID_HOME, ANDROID_NDK_HOME and
THREERT_JSC_LIB_DIR. Follow [the pinned JSC build](../JSC.md) first.
From the repository root:

```sh
cd android/openxr
curl -fLsS https://repo.maven.apache.org/maven2/org/khronos/openxr/openxr_loader_for_android/1.1.36/openxr_loader_for_android-1.1.36.aar -o /tmp/orbit-loader.aar
export OPENXR_LOADER_AAR=/tmp/orbit-loader.aar
echo "7bb8ef37f7fe138233998c64529e0808ee33f588986a6e54a9015abc40b44be7  $OPENXR_LOADER_AAR" | shasum -a 256 -c -
node test.mjs
bash build.sh
adb -d install -r out/OrbitNative.apk
adb -d shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n dev.threert.orbitxr/.Orbit
adb -d logcat -s OrbitNative OpenXR-Loader AndroidRuntime
```

The debug keystore is local and untracked. The JS test exercises real Three.js
camera matrices with a recording renderer. A successful native smoke test
requires the on-device log to reach `Submitted stereo frame`, a visibly
correct image in both eyes, head movement and firing. Installation or a
successful xrCreateInstance alone does not prove that a frame was submitted.
Use for local development. Before binary distribution follow the upstream
[JSC licensing and relinking checklist](../JSC.md) and include the loader,
Three.js, Rust and NDK notices.

## Sound

Version 0.2 uses a 48 kHz stereo AAudio callback while OpenXR is focused.
The host synthesizes short effects at stream startup. The game sends event
bits for trigger fire, head-aim fire, hit confirmation, pulse, shield damage,
recharge and defeat. Losing XR focus closes the stream. Audio initialization
failure is nonfatal and reported in the OrbitNative log. For the offline
mixer test run `rustc --edition 2024 --test src/audio.rs -o out/audio-test && out/audio-test`
after building.
