#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build LaunchpadCamera.systemextension/Contents/MacOS
clang -O2 -c -arch arm64 -mmacosx-version-min=13.0 FrameReader.c -o build/FrameReader-arm64.o
clang -O2 -c -arch x86_64 -mmacosx-version-min=13.0 FrameReader.c -o build/FrameReader-x86_64.o
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos13.0" -import-objc-header FrameReader.h CameraExtension.swift "build/FrameReader-$arch.o" -o "build/CameraExtension-$arch"
done
lipo -create build/CameraExtension-arm64 build/CameraExtension-x86_64 -output LaunchpadCamera.systemextension/Contents/MacOS/LaunchpadCamera
/usr/bin/python3 - <<'PY'
import os, plistlib
data={'CFBundleExecutable':'LaunchpadCamera','CFBundleIdentifier':'com.moyuu.launchpad.camera-extension','CFBundleName':'LaunchpadCamera','CFBundlePackageType':'SYSX','CFBundleVersion':'1','CFBundleShortVersionString':'1.0.0','LSMinimumSystemVersion':'13.0','CMIOExtension':{'CMIOExtensionMachServiceName':os.environ.get('LAUNCHPAD_APPLE_TEAM_ID','UNSIGNED')+'.com.moyuu.launchpad.camera-extension'},'NSSystemExtensionUsageDescription':'将已配对平板的相机作为电脑摄像头。'}
with open('LaunchpadCamera.systemextension/Contents/Info.plist','wb') as f: plistlib.dump(data,f)
PY
codesign --force --sign "${LAUNCHPAD_CAMERA_SIGN_IDENTITY:--}" --entitlements CameraExtension.entitlements LaunchpadCamera.systemextension
node_headers="$(node -p "require('path').join(require('path').dirname(process.execPath),'../include/node')")"
clang++ -std=c++17 -O2 -fobjc-arc -mmacosx-version-min=13.0 -arch arm64 -arch x86_64 \
  -DNODE_GYP_MODULE_NAME=camera_activation -I"$node_headers" -bundle -undefined dynamic_lookup \
  -framework Foundation -framework SystemExtensions CameraActivation.mm -o camera-activation.node
codesign --force --sign - camera-activation.node
