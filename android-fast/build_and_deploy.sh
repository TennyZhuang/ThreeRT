#!/usr/bin/env bash
set -euo pipefail

ROOT="/Users/evan/code/3rt/android-fast"
REMOTE="x1nano"
RDIR="~/code/android-fast"

echo "=== 1. Compile PocketJS Tailwind + Solid JSX & bundle runtime.js locally ==="
mkdir -p "$ROOT/assets"
bun "$ROOT/build_runtime.ts"
ls -lh "$ROOT/assets/runtime.js"

echo "=== 2. Sync tiny source tree to x1nano ==="
rsync -az --delete \
  --exclude 'native/target' \
  --exclude 'build' \
  "$ROOT/" "$REMOTE:$RDIR/"

echo "=== 3. Build Rust .so + Java DEX + signed APK & install on Retroid Pocket Duo ==="
ssh "$REMOTE" 'bash -euo pipefail' << 'REMOTE_SCRIPT'
export JAVA_HOME=/home/evan/.local/share/mise/installs/java/temurin-21.0.13.1+2.0.LTS
export ANDROID_HOME=$HOME/Android/Sdk
export NDK=$ANDROID_HOME/ndk/29.0.14206865
export NDK_BIN=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/build-tools/36.0.0:$HOME/.cargo/bin:$PATH"
JAR="$ANDROID_HOME/platforms/android-36/android.jar"

cd ~/code/android-fast

# Ensure libjsc.so + libc++_shared.so extracted once
if [ ! -f /tmp/jsc_extract/lib/arm64-v8a/libjsc.so ]; then
  mkdir -p /tmp/jsc_extract
  unzip -qo ~/code/threert-handheld-lab/test.apk lib/arm64-v8a/libjsc.so lib/arm64-v8a/libc++_shared.so -d /tmp/jsc_extract
fi

# 3a. Compile meshoptimizer v0.22 C++ static library (topology-preserving QEM LOD simplifier!)
mkdir -p /tmp/meshopt_build
if [ ! -f /tmp/meshopt_build/libmeshopt.a ] || [ native/csrc/simplifier.cpp -nt /tmp/meshopt_build/libmeshopt.a ]; then
  "$NDK_BIN/aarch64-linux-android29-clang++" -O3 -fno-exceptions -fno-rtti -c native/csrc/simplifier.cpp -o /tmp/meshopt_build/simplifier.o
  "$NDK_BIN/aarch64-linux-android29-clang++" -O3 -fno-exceptions -fno-rtti -c native/csrc/indexgenerator.cpp -o /tmp/meshopt_build/indexgenerator.o
  "$NDK_BIN/aarch64-linux-android29-clang++" -O3 -fno-exceptions -fno-rtti -c native/csrc/vfetchoptimizer.cpp -o /tmp/meshopt_build/vfetchoptimizer.o
  "$NDK_BIN/llvm-ar" rcs /tmp/meshopt_build/libmeshopt.a /tmp/meshopt_build/simplifier.o /tmp/meshopt_build/indexgenerator.o /tmp/meshopt_build/vfetchoptimizer.o
fi

# 3b. Compile Rust libthreert_fast.so for aarch64-linux-android
cd native
CC_aarch64_linux_android="$NDK_BIN/aarch64-linux-android29-clang" \
AR_aarch64_linux_android="$NDK_BIN/llvm-ar" \
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$NDK_BIN/aarch64-linux-android29-clang" \
RUSTFLAGS="-L /tmp/jsc_extract/lib/arm64-v8a -l jsc -l c++_shared -L /tmp/meshopt_build -l static=meshopt" \
cargo build --release --target aarch64-linux-android
cd ..

# 3b. Compile Java -> classes.dex
rm -rf build && mkdir -p build/cls build/apk/lib/arm64-v8a build/apk/assets
javac -source 11 -target 11 -nowarn -Xlint:-options -classpath "$JAR" -d build/cls java/dev/threert/fast/MainActivity.java
d8 --release --min-api 29 --lib "$JAR" --output build/apk build/cls/dev/threert/fast/*.class

# 3c. Assemble APK (uncompressed aligned .so libs!)
cp native/target/aarch64-linux-android/release/libthreert_fast.so build/apk/lib/arm64-v8a/
cp /tmp/jsc_extract/lib/arm64-v8a/libjsc.so build/apk/lib/arm64-v8a/
cp /tmp/jsc_extract/lib/arm64-v8a/libc++_shared.so build/apk/lib/arm64-v8a/
cp assets/runtime.js build/apk/assets/

aapt2 link -I "$JAR" --manifest AndroidManifest.xml -o build/unaligned.apk
(
  cd build/apk
  zip -q ../unaligned.apk classes.dex assets/runtime.js
  zip -q -0 ../unaligned.apk lib/arm64-v8a/libthreert_fast.so lib/arm64-v8a/libjsc.so lib/arm64-v8a/libc++_shared.so
)
zipalign -f -p 4 build/unaligned.apk build/aligned.apk

if [ ! -f /tmp/threert_fast.keystore ]; then
  keytool -genkeypair -v -keystore /tmp/threert_fast.keystore -storepass android -alias debug -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=ThreeRTFast" >/dev/null 2>&1
fi
apksigner sign --ks /tmp/threert_fast.keystore --ks-pass pass:android --out build/ThreeRTFast.apk build/aligned.apk
ls -lh build/ThreeRTFast.apk build/apk/lib/arm64-v8a/libthreert_fast.so

adb install -r build/ThreeRTFast.apk
REMOTE_SCRIPT
