#!/usr/bin/env bash
# Prepare the same paths used by android/build.ts. No sudo, shell profile or SDK manager.
set -euo pipefail
export LC_ALL=C

fail() { printf 'setup: %s\n' "$*" >&2; exit 1; }
log() { printf 'setup: %s\n' "$*"; }
need() { command -v "$1" >/dev/null || fail "Install $1 first (see android/SETUP.md)"; }
check=0
offline=0
sdk_accepted=0
for arg in "$@"; do
  case "$arg" in
    --check) check=1; offline=1 ;;
    --offline) offline=1 ;;
    --sdk-license-accepted) sdk_accepted=1 ;;
    --help|-h)
      cat <<'HELP'
Usage: bash android/tools/setup.sh [--check | --offline] [--sdk-license-accepted]
  Default     Prepare missing local tools and dependencies. Never replace signing keys.
  --check     Verify installed components without downloading or installing anything.
  --offline   Use cached archives and packages only. May generate a local development key.
  --sdk-license-accepted  Confirm prior agreement to the Android SDK terms for downloads.
See android/SETUP.md for prerequisites, environment variables and the offline workflow.
HELP
      exit 0 ;;
    *) fail "Unknown option $arg (see --help)" ;;
  esac
done

root=$(cd "$(dirname "$0")/../.." && pwd -P)
cd "$root"
cache=${THREERT_ANDROID_HOME:-"$HOME/.cache/threert-android"}
ndk=${ANDROID_NDK_HOME:-"$cache/ndk"}
jdk=${JAVA_HOME:-"$cache/jdk/Contents/Home"}
if [[ -n ${ANDROID_HOME:-} ]]; then
  tool=${ANDROID_BUILD_TOOLS:-"$ANDROID_HOME/build-tools/35.0.0"}
  jar=${ANDROID_JAR:-"$ANDROID_HOME/platforms/android-35/android.jar"}
else
  tool=${ANDROID_BUILD_TOOLS:-"$cache/build-tools/android-15"}
  jar=${ANDROID_JAR:-"$cache/platform/android-35/android.jar"}
fi
key=${THREERT_ANDROID_KEY:-"$cache/dev-key.pk8"}
cert=${THREERT_ANDROID_CERT:-"$cache/dev-cert.pem"}
jsc=${THREERT_JSC_LIB_DIR:-"$cache/modern/oven-groups"}
for path in "$cache" "$ndk" "$jdk" "$tool" "$jar" "$key" "$cert" "$jsc"; do
  [[ $path == /* ]] || fail "Use absolute paths for build settings ($path)"
done
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) jdk_host=aarch64_mac; jdk_sha=2a88ccb044a8fb00957be93245da6357c11b55717511509d147cbcc5d93b2109 ;;
  Darwin-x86_64) jdk_host=x64_mac; jdk_sha=63a1469b52a8063a9f70e539f815093f3a33ef71e6f901b5f43545dbe4e72858 ;;
  Linux-x86_64) jdk_host=x64_linux; jdk_sha=0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4 ;;
  *) fail 'Use macOS (arm64 or x86-64) or Linux x86-64' ;;
esac
case "$jdk_host" in
  *_mac)
    host=darwin; sdk_host=macosx
    tools_sha=530cdbd1ec315e1477624d7ed2f0f2962108d69f36eddba5894cef9ea2cedb48
    ndk_sha=8c5685457c58a88527367d46d3f14e8c727d962c39f85344cff0c0768a73c3b7 ;;
  *_linux)
    host=linux; sdk_host=linux
    tools_sha=bd3a4966912eb8b30ed0d00b0cda6b6543b949d5ffe00bea54c04c81e1561d88
    ndk_sha=59c2f6dc96743b5daf5d1626684640b20a6bd2b1d85b13156b90333741bad5cc ;;
esac

for cmd in node rustup cargo cc zip openssl; do need "$cmd"; done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || fail 'Use Node.js 24 or newer'
if command -v sha256sum >/dev/null; then
  digest() { sha256sum < "$1" | awk '{print $1}'; }
else
  need shasum
  digest() { shasum -a 256 < "$1" | awk '{print $1}'; }
fi
scratch=
trap 'if [[ -n $scratch ]]; then rm -rf "$scratch"; fi' EXIT
workspace() {
  [[ -z $scratch ]] || return 0
  mkdir -p "$cache"
  scratch=$(mktemp -d "$cache/.setup.XXXXXXXX")
}
absent() { [[ ! -e $1 && ! -L $1 ]]; }
verify_archive() {
  [[ $(digest "$1") == "$2" ]] || fail "SHA-256 mismatch for $1. Check the host and archive version."
}
# Extract into a private staging area only after checking the digest. The final
# directories can also be pre-existing SDK installations owned by the developer.
install_tool() {
  local name=$1 url=$2 sha=$3 prefix=$4 dir=$5
  local archive="$cache/$name" tmp
  (( check == 0 )) || fail "Missing $dir"
  absent "$dir" || fail "Incomplete $dir. Repair it or choose another path."
  if absent "$archive"; then
    (( offline == 0 )) || fail "Offline mode needs $archive"
    if [[ $name == *.zip && $sdk_accepted == 0 ]]; then
      fail 'Read the Android SDK terms in android/SETUP.md. Downloads require --sdk-license-accepted.'
    fi
    need curl
    workspace
    log "Downloading $url"
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 4 --continue-at - "$url" -o "$scratch/$name"
    verify_archive "$scratch/$name" "$sha"
    mv "$scratch/$name" "$archive"
  else
    verify_archive "$archive" "$sha"
  fi
  workspace
  log "Installing $name into $dir"
  tmp=$(mktemp -d "$scratch/unpack.XXXXXXXX")
  if [[ $name == *.zip ]]; then
    need unzip
    unzip -q "$archive" -d "$tmp"
  else
    need tar
    tar -xzf "$archive" -C "$tmp"
  fi
  mkdir -p "$(dirname "$dir")"
  mv "$tmp/$prefix" "$dir"
}

google=https://dl.google.com/android/repository
if [[ ! -s $jar ]]; then
  [[ $jar == "$cache/platform/android-35/android.jar" ]] || fail "Missing configured ANDROID_JAR at $jar"
  install_tool platform.zip "$google/platform-35_r02.zip" \
    0988cacad01b38a18a47bac14a0695f246bc76c1b06c0eeb8eb0dc825ab0c8e0 android-35 "$(dirname "$jar")"
fi
[[ -s $jar ]] || fail "Missing $jar"
properties="$(dirname "$jar")/source.properties"
if [[ -f $properties ]]; then
  grep -Eq '^AndroidVersion\.ApiLevel *= *35[[:space:]]*$' "$properties" ||
    fail 'Set ANDROID_JAR to the API 35 platform jar'
fi
if absent "$tool"; then
  [[ $tool == "$cache/build-tools/android-15" ]] || fail "Missing configured ANDROID_BUILD_TOOLS at $tool"
  install_tool build-tools.zip "$google/build-tools_r35_$sdk_host.zip" "$tools_sha" android-15 "$tool"
fi
grep -Eq '^Pkg\.Revision *= *35\.0\.0[[:space:]]*$' "$tool/source.properties" ||
  fail 'Use Android SDK Build Tools 35.0.0'
for cmd in aapt2 apksigner d8 zipalign; do [[ -x $tool/$cmd ]] || fail "Missing $tool/$cmd"; done
for cmd in apksigner d8; do [[ -s $tool/lib/$cmd.jar ]] || fail "Missing $tool/lib/$cmd.jar"; done
if absent "$ndk"; then
  [[ $ndk == "$cache/ndk" ]] || fail "Missing configured ANDROID_NDK_HOME at $ndk"
  install_tool ndk.zip "$google/android-ndk-r27c-$host.zip" "$ndk_sha" android-ndk-r27c "$ndk"
fi
pre="$ndk/toolchains/llvm/prebuilt/$host-x86_64"
for cmd in aarch64-linux-android29-clang aarch64-linux-android29-clang++ llvm-nm llvm-readelf; do
  [[ -x $pre/bin/$cmd ]] || fail "Missing $pre/bin/$cmd"
done
[[ -s $pre/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so ]] || fail 'Missing NDK ARM64 libc++'
if absent "$jdk"; then
  [[ $jdk == "$cache/jdk/Contents/Home" ]] || fail "Missing configured JAVA_HOME at $jdk"
  dest="$cache/jdk"
  if [[ $host == linux ]]; then dest="$jdk"; fi
  install_tool jdk.tar.gz "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_${jdk_host}_hotspot_17.0.21.1_2.tar.gz" \
    "$jdk_sha" jdk-17.0.21.1+2 "$dest"
fi
[[ -x $jdk/bin/javac && -x $jdk/bin/java ]] && grep -Eq '^JAVA_VERSION="17(\.|")' "$jdk/release" ||
  fail 'Set JAVA_HOME to a JDK 17 installation'
log 'SDK 35, Build Tools 35.0.0, ARM64 NDK and JDK 17 ready'

# Invoke rustup explicitly so even an uninstalled repository pin cannot trigger
# a toolchain download in check or offline mode.
export RUSTUP_AUTO_INSTALL=0
channel=$(sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' rust-toolchain.toml)
[[ -n $channel ]] || fail 'Missing Rust toolchain pin'
target=aarch64-linux-android
if ! rustup run "$channel" rustc --version >/dev/null 2>&1; then
  (( offline == 0 )) || fail "Missing Rust $channel in rustup"
  rustup toolchain install "$channel" --no-self-update --profile minimal --target "$target,wasm32-unknown-unknown"
fi
for arch in "$target" wasm32-unknown-unknown; do
  dir=$(rustup run "$channel" rustc --print target-libdir --target "$arch")
  if ! compgen -G "$dir/libstd-*.rlib" >/dev/null; then
    (( offline == 0 )) || fail "Missing Rust $channel target $arch"
    rustup target add --toolchain "$channel" "$arch"
  fi
done
metadata() {
  rustup run "$channel" cargo metadata --offline --locked --format-version 1 \
    --filter-platform "$target" --manifest-path android/native/Cargo.toml >/dev/null
}
if (( offline )); then
  metadata || fail 'Check the native lockfile and run setup online to warm the Cargo cache.'
elif ! metadata 2>/dev/null; then
  rustup run "$channel" cargo fetch --locked --target "$target" --manifest-path android/native/Cargo.toml
  metadata
fi
log "Rust $channel and locked $target dependencies ready"

packages_ready() {
  node - "$@" <<'NODE'
const lock = require('./package-lock.json').packages;
const packages = process.argv.slice(2);
if (packages.includes('esbuild')) packages.push('@esbuild/' + process.platform + '-' + process.arch);
for (const name of packages) {
  const path = 'node_modules/' + name;
  try {
    if (require('./' + path + '/package.json').version !== lock[path].version) process.exit(1);
  } catch { process.exit(1); }
}
NODE
}
node_deps() (
  local dir=$1
  shift
  cd "$dir"
  if ! packages_ready "$@"; then
    (( check == 0 )) || fail "Missing or stale npm packages in $dir"
    absent node_modules || fail "Incomplete node_modules in $dir. Move it aside before setup or run npm ci there."
    need npm
    if (( offline )); then export npm_config_offline=true; fi
    npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
    packages_ready "$@" || fail "Incomplete npm installation in $dir"
  fi
)
node_deps "$root" three esbuild
node_deps "$root/android" linkedom acorn acorn-walk
if (( offline )); then
  node android/tools/prepare.ts --offline
else
  node android/tools/prepare.ts --ensure
fi
log 'JavaScript dependencies and catalog plans ready'

if (( check )) || [[ -f $jsc/libjsc.so ]]; then
  bash android/tools/jsc-build.sh --verify
elif (( offline )); then
  bash android/tools/jsc-build.sh --offline
else
  bash android/tools/jsc-build.sh
fi

if absent "$key" && absent "$cert"; then
  (( check == 0 )) || fail 'Missing signing pair. Run setup to create a local development identity.'
  [[ -z ${THREERT_ANDROID_KEY+x} && -z ${THREERT_ANDROID_CERT+x} ]] ||
    fail 'Configured signing files must already exist'
  absent "$cache/dev-key.pem" || fail 'Existing dev-key.pem found. Restore its matching PKCS#8 key and certificate.'
  workspace
  case "$(cd "$cache" && pwd -P)/" in "$root"/*) fail 'Keep the development signing identity outside the repository' ;; esac
  (
    umask 077
    openssl req -new -x509 -newkey rsa:3072 -nodes -days 3650 -subj '/CN=ThreeRT Local Development' \
      -keyout "$scratch/key.pem" -out "$scratch/dev-cert.pem"
    openssl pkcs8 -topk8 -nocrypt -in "$scratch/key.pem" -outform DER -out "$scratch/dev-key.pk8"
    ln "$scratch/dev-key.pk8" "$key"
    ln "$scratch/dev-cert.pem" "$cert"
  )
  log "Created development signing pair under $cache"
fi
[[ -s $key && -s $cert ]] || fail 'Incomplete signing identity. Restore both matching files. No keys were replaced.'
pub=$(openssl pkey -passin pass: -inform DER -in "$key" -pubout)
[[ $pub == "$(openssl x509 -in "$cert" -pubkey -noout)" ]] || fail 'Signing key and certificate do not match'
log 'Ready. Run CARGO_NET_OFFLINE=true node android/build.ts'
