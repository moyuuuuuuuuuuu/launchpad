#!/bin/bash
set -euo pipefail
ios_root="$(cd "$(dirname "$0")/.." && pwd)"
test_output="$(mktemp -d "${TMPDIR:-/tmp}/launchpad-ios-core.XXXXXX")"
trap 'rm -rf "$test_output"' EXIT
swiftc -swift-version 5 "$ios_root/ClientCore.swift" "$ios_root/LocalFiles.swift" "$ios_root/tests/main.swift" -o "$test_output/core-tests"
"$test_output/core-tests"
