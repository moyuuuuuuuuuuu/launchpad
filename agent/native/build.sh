#!/bin/sh
set -eu
cd "$(dirname "$0")"
clang -O2 -arch arm64 -arch x86_64 -framework AppKit mac-control.m -o mac-control
codesign --force --sign - mac-control
