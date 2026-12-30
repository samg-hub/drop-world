#!/usr/bin/env bash
# Build Drop World APK: Blood game -> android-arm64 cdylib -> signed APK.
set -euo pipefail
cd "$(dirname "$0")"

export PATH="$HOME/.blood/bin:$PATH"
export JAVA_HOME="${JAVA_HOME:-$HOME/tools/jdk17}"
export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK_VERSION="${NDK_VERSION:-27.2.12479018}"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/$NDK_VERSION}"
BUILD_TOOLS="$ANDROID_HOME/build-tools/35.0.0"
ANDROID_JAR="$ANDROID_HOME/platforms/android-35/android.jar"

mkdir -p build/lib/arm64-v8a build/res

echo "== blood test/check =="
blood test
blood check

echo "== blood build android-arm64 =="
blood build drop_world --release --emit cdylib --target android-arm64 \
  -o build/lib/arm64-v8a/libdropworld.so
ls -lh build/lib/arm64-v8a/libdropworld.so
"$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-nm" -D --defined-only \
  build/lib/arm64-v8a/libdropworld.so | grep -E 'ANativeActivity_onCreate|drop_game' || true

echo "== package APK =="
"$BUILD_TOOLS/aapt2" compile --dir android/res -o build/res.zip
"$BUILD_TOOLS/aapt2" link \
  -I "$ANDROID_JAR" \
  --manifest android/AndroidManifest.xml \
  --min-sdk-version 28 --target-sdk-version 35 \
  -o build/unsigned.apk build/res.zip

python3 - <<'PY'
import zipfile
with zipfile.ZipFile("build/unsigned.apk", "a", zipfile.ZIP_STORED) as z:
    z.write("build/lib/arm64-v8a/libdropworld.so", "lib/arm64-v8a/libdropworld.so")
PY

"$BUILD_TOOLS/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk

if [ ! -f dropworld.keystore ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore dropworld.keystore \
    -alias dropworld -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass dropworld123 -keypass dropworld123 \
    -dname "CN=Drop World, O=Amir, C=IR"
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks dropworld.keystore --ks-pass pass:dropworld123 --key-pass pass:dropworld123 \
  --out drop-world.apk build/aligned.apk

echo "== verify =="
"$BUILD_TOOLS/apksigner" verify --verbose --print-certs drop-world.apk
"$BUILD_TOOLS/aapt2" dump badging drop-world.apk | head -n 8
ls -lh drop-world.apk
sha256sum drop-world.apk
