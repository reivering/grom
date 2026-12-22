#!/usr/bin/env bash
# Builds ios/Grom.ipa from web/dist. Needs a Mac with Xcode (GitHub Actions has one) and Rust.
# SDK=iphonesimulator builds ios/build/Payload/Grom.app for the simulator instead.
# shortcut: unsigned, so it is installed with xtool, AltStore or Sideloadly; sign it once there's an Apple Developer account.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${SDK:-iphoneos}"
TARGET=arm64-apple-ios16.0
RUST_TARGET=aarch64-apple-ios
if [ "$SDK" = iphonesimulator ]; then TARGET+=-simulator; RUST_TARGET+=-sim; fi
VERSION="$(sed -n 's/.*versionName="\([^"]*\)".*/\1/p' ../android/AndroidManifest.xml)"

APP=build/Payload/Grom.app
rm -rf build Grom.ipa
mkdir -p "$APP"
IPHONEOS_DEPLOYMENT_TARGET=16.0 cargo rustc --release --lib --crate-type staticlib --target "$RUST_TARGET" --manifest-path ../backend/Cargo.toml
xcrun --sdk "$SDK" swiftc -O -swift-version 5 -parse-as-library -target "$TARGET" Grom.swift Publik.swift \
  "../backend/target/$RUST_TARGET/release/libgrom_backend.a" -framework Security -framework SystemConfiguration -lc++ -Xlinker -dead_strip -o "$APP/Grom"
strip -x "$APP/Grom"
cp -R ../web/dist "$APP/www"
cp Info.plist ../desktop/publik-app-token.txt "$APP/"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$APP/Info.plist"
plutil -replace CFBundleVersion -string "$VERSION" "$APP/Info.plist"
icon() { sips -z "$1" "$1" ../assets/icon-1024.png --out "$APP/$2.png" >/dev/null; }
icon 120 Icon60@2x; icon 180 Icon60@3x; icon 152 Icon76@2x~ipad
if [ "$SDK" = iphoneos ]; then
  (cd build && zip -qr ../Grom.ipa Payload)
  ls -lh Grom.ipa
fi
