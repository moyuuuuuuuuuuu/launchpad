#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build LaunchpadAudio.driver/Contents/MacOS
clang++ -std=c++17 -O2 -fPIC -mmacosx-version-min=13.0 -arch arm64 -arch x86_64 \
  -Ivendor/libaspl/include -Ivendor/libaspl/src -Wno-deprecated-declarations \
  -bundle -framework CoreAudio -framework CoreFoundation AudioDriver.cpp vendor/libaspl/src/*.cpp \
  -o LaunchpadAudio.driver/Contents/MacOS/LaunchpadAudio
cp AudioDriver-Info.plist LaunchpadAudio.driver/Contents/Info.plist
mkdir -p LaunchpadAudio.driver/Contents/Resources
cp vendor/libaspl/LICENSE LaunchpadAudio.driver/Contents/Resources/libASPL-LICENSE.txt
codesign --force --sign - LaunchpadAudio.driver
clang++ -std=c++17 -O2 -mmacosx-version-min=13.0 -arch arm64 -arch x86_64 -fobjc-arc \
  -framework Foundation -framework AudioToolbox -framework CoreAudio -framework CoreMediaIO \
  AudioHelper.mm -o av-audio-helper
codesign --force --sign - av-audio-helper
