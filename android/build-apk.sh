#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

ROOT="${GROM_ANDROID_ROOT:-$SCRIPT_DIR}"
WEB_DIST="${GROM_WEB_DIST:-$REPO_ROOT/web/dist}"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/home/cyril/Android/Sdk}}"
JAVA_HOME="${JAVA_HOME:-/home/cyril/Android/jdk-21}"

# Pick installed build-tools & platform dynamically (works both locally and in GitHub Actions)
BUILD_TOOLS_DIR="$(ls -1 "$SDK/build-tools" | sort -V | tail -n 1)"
PLATFORM_DIR="$(ls -1 "$SDK/platforms" | grep '^android-' | sort -V | tail -n 1)"
BUILD_TOOLS="$SDK/build-tools/$BUILD_TOOLS_DIR"
PLATFORM="$SDK/platforms/$PLATFORM_DIR/android.jar"

export PATH="$JAVA_HOME/bin:$BUILD_TOOLS:$PATH"

WORK="$ROOT/build"
rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/res/mipmap-anydpi-v26" "$WORK/res/drawable" "$WORK/assets/www" "$WORK/compiled_res"

# Copy built web frontend into assets/www
cp -r "$WEB_DIST"/* "$WORK/assets/www/"
cp "$REPO_ROOT/desktop/publik-app-token.txt" "$WORK/assets/"

# Generate crisp OLED monochrome adaptive launcher icon (XML vector)
cat > "$WORK/res/mipmap-anydpi-v26/ic_launcher.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/black" />
    <foreground>
        <inset android:inset="4%">
            <vector android:width="108dp" android:height="108dp"
                android:viewportWidth="512" android:viewportHeight="512">
                <!-- Outer G arc -->
                <path
                    android:pathData="M354.1,167.67 A132,132 0 1,0 388,256"
                    android:strokeColor="#FFFFFF"
                    android:strokeWidth="44"
                    android:strokeLineCap="butt" />
                <!-- Horizontal crossbar -->
                <path
                    android:pathData="M256,234 L410,234 L410,278 L256,278 Z"
                    android:fillColor="#FFFFFF" />
                <!-- Concentric inner vinyl groove arc -->
                <path
                    android:pathData="M313.96,203.81 A78,78 0 1,0 256,334"
                    android:strokeColor="#73FFFFFF"
                    android:strokeWidth="14"
                    android:strokeLineCap="round" />
                <!-- Center turntable spindle dot -->
                <path
                    android:pathData="M256,234 A22,22 0 1,0 256,278 A22,22 0 1,0 256,234 Z"
                    android:fillColor="#FFFFFF" />
            </vector>
        </inset>
    </foreground>
</adaptive-icon>
EOF

# Media notification icons (status bar logo + player controls), white vectors
vec() { # name viewport path...
    local name="$1" vp="$2"; shift 2
    {
        echo '<?xml version="1.0" encoding="utf-8"?>'
        echo "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\" android:width=\"24dp\" android:height=\"24dp\" android:viewportWidth=\"$vp\" android:viewportHeight=\"$vp\">"
        for p in "$@"; do echo "    $p"; done
        echo '</vector>'
    } > "$WORK/res/drawable/$name.xml"
}
vec ic_np_play 24 '<path android:fillColor="#FFFFFFFF" android:pathData="M8,5.14v13.72a1,1 0,0 0,1.52 0.85l11.04,-6.86a1,1 0,0 0,0 -1.7L9.52,4.29A1,1 0,0 0,8 5.14z"/>'
vec ic_np_pause 24 '<path android:fillColor="#FFFFFFFF" android:pathData="M7,4h3a1,1 0,0 1,1 1v14a1,1 0,0 1,-1 1H7a1,1 0,0 1,-1 -1V5a1,1 0,0 1,1 -1zM14,4h3a1,1 0,0 1,1 1v14a1,1 0,0 1,-1 1h-3a1,1 0,0 1,-1 -1V5a1,1 0,0 1,1 -1z"/>'
vec ic_np_prev 24 '<path android:fillColor="#FFFFFFFF" android:pathData="M6,5h2v14H6zM19,5.87v12.26a1,1 0,0 1,-1.55 0.83L9.5,13.66a2,2 0,0 1,0 -3.32l7.95,-5.3A1,1 0,0 1,19 5.87z"/>'
vec ic_np_next 24 '<path android:fillColor="#FFFFFFFF" android:pathData="M16,5h2v14h-2zM5,5.87v12.26a1,1 0,0 0,1.55 0.83l7.95,-5.3a2,2 0,0 0,0 -3.32L6.55,5.04A1,1 0,0 0,5 5.87z"/>'
vec ic_stat_grom 512 \
    '<path android:pathData="M354.1,167.67 A132,132 0 1,0 388,256" android:strokeColor="#FFFFFFFF" android:strokeWidth="56"/>' \
    '<path android:pathData="M256,228 L416,228 L416,284 L256,284 Z" android:fillColor="#FFFFFFFF"/>'

# 1. Compile resources with aapt2
aapt2 compile --dir "$WORK/res" -o "$WORK/compiled_res.zip"

# 2. Link resources + AndroidManifest + assets into base APK and generate R.java
aapt2 link \
    -o "$WORK/grom-unaligned.apk" \
    -I "$PLATFORM" \
    --manifest "$ROOT/AndroidManifest.xml" \
    --java "$WORK/gen" \
    -A "$WORK/assets" \
    --auto-add-overlay \
    "$WORK/compiled_res.zip"

# 3. Compile Java sources
javac --release 11 \
    -cp "$PLATFORM" \
    -d "$WORK/classes" \
    "$WORK/gen/lol/cyril/grom/R.java" \
    "$ROOT"/src/lol/cyril/grom/*.java

# 4. Convert .class files to classes.dex using d8
d8 --lib "$PLATFORM" \
    --min-api 24 \
    --output "$WORK" \
    $(find "$WORK/classes" -name "*.class")

# 5. Build the backend as a native library, so the app can play without a server
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_LATEST_HOME:-$(ls -d "$SDK"/ndk/* | sort -V | tail -n 1)}}"
NDK_BIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
for pair in aarch64-linux-android:arm64-v8a armv7-linux-androideabi:armeabi-v7a x86_64-linux-android:x86_64; do
    target="${pair%%:*}"; abi="${pair##*:}"; env_name="${target//-/_}"
    clang="$NDK_BIN/${target/armv7-/armv7a-}24-clang"
    # 16 KB pages: newer Android phones refuse libraries built for 4 KB only
    env "CC_$env_name=$clang" "AR_$env_name=$NDK_BIN/llvm-ar" \
        "CARGO_TARGET_${env_name^^}_LINKER=$clang" \
        "CARGO_TARGET_${env_name^^}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384 -C strip=symbols" \
        cargo rustc --release --lib --crate-type cdylib --target "$target" --manifest-path "$REPO_ROOT/backend/Cargo.toml"
    mkdir -p "$WORK/lib/$abi"
    cp "$REPO_ROOT/backend/target/$target/release/libgrom_backend.so" "$WORK/lib/$abi/"
done

# Add classes.dex and the native libraries to the APK
(cd "$WORK" && python3 -c "
import glob, zipfile
with zipfile.ZipFile('grom-unaligned.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    for f in ['classes.dex', *glob.glob('lib/*/*.so')]: z.write(f)")

# 6. Align APK
zipalign -f -p 4 "$WORK/grom-unaligned.apk" "$WORK/grom-aligned.apk"

# 7. Sign APK with debug keystore (create once if missing)
KEYSTORE="$ROOT/debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
    keytool -genkeypair -v \
        -keystore "$KEYSTORE" \
        -storepass android \
        -alias gromdebug \
        -keypass android \
        -keyalg RSA \
        -keysize 2048 \
        -validity 10000 \
        -dname "CN=Grom,O=Grom,C=US" >/dev/null 2>&1
fi

apksigner sign \
    --ks "$KEYSTORE" \
    --ks-pass pass:android \
    --ks-key-alias gromdebug \
    --key-pass pass:android \
    --out "$ROOT/grom.apk" \
    "$WORK/grom-aligned.apk"

apksigner verify "$ROOT/grom.apk"
ls -lh "$ROOT/grom.apk"
echo "APK built successfully at $ROOT/grom.apk"
