#!/bin/sh
set -eu
cd "$(dirname "$0")"
bin="${JAVA_HOME:-${THREERT_ANDROID_HOME:-$HOME/.cache/threert-android}/jdk/Contents/Home}/bin"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/threert-cache-test.XXXXXXXX")
trap 'find "$tmp" -depth -delete' EXIT
src=../src/dev/threert/play
"$bin/javac" -encoding UTF-8 -d "$tmp" "$src/ResourceCache.java" "$src/ResourceClient.java" dev/threert/play/ResourceClientTest.java
"$bin/java" -cp "$tmp" dev.threert.play.ResourceClientTest "$tmp"
