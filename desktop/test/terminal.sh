#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
swiftc -target arm64-apple-macos14.0 -I .build/release/Modules Power.swift test/main.swift .build/release/SwiftTerm.build/*.o -o .build/test-tools
.build/test-tools
