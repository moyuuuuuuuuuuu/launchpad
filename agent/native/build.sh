#!/bin/sh
set -eu
cd "$(dirname "$0")"
clang -O2 -mmacosx-version-min=13.0 -arch arm64 -arch x86_64 -fobjc-arc -framework AppKit -framework CoreAudio -framework IOKit -framework ApplicationServices mac-control.m -o mac-control
codesign --force --sign - mac-control
