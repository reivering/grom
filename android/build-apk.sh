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
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/res/mipmap-anydpi-v26" "$WORK/assets/www" "$WORK/compiled_res"

# Copy built web frontend into assets/www
cp -r "$WEB_DIST"/* "$WORK/assets/www/"

# Generate crisp OLED monochrome adaptive launcher icon (XML vector)
cat > "$WORK/res/mipmap-anydpi-v26/ic_launcher.xml" <<'EOF'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/black" />
    <foreground>
        <inset android:inset="22%">
            <vector android:width="108dp" android:height="108dp"
                android:viewportWidth="24" android:viewportHeight="24">
                <path android:fillColor="#FFFFFF"
                    android:pathData="M12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM12,15c-1.66,0 -3,-1.34 -3,-3s1.34,-3 3,-3 3,1.34 3,3 -1.34,3 -3,3z"/>
                <path android:fillColor="#000000"
                    android:pathData="M12,10.5c-0.83,0 -1.5,0.67 -1.5,1.5s0.67,1.5 1.5,1.5 1.5,-0.67 1.5,-1.5 -0.67,-1.5 -1.5,-1.5z"/>
            </vector>
        </inset>
    </foreground>
</adaptive-icon>
EOF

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
    "$ROOT/src/lol/cyril/grom/MainActivity.java"

# 4. Convert .class files to classes.dex using d8
d8 --lib "$PLATFORM" \
    --min-api 24 \
    --output "$WORK" \
    $(find "$WORK/classes" -name "*.class")

# 5. Add classes.dex to APK
python3 -c "import zipfile; z = zipfile.ZipFile('$WORK/grom-unaligned.apk', 'a', zipfile.ZIP_DEFLATED); z.write('$WORK/classes.dex', 'classes.dex'); z.close()"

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
