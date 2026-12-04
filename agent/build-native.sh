#!/usr/bin/env bash
set -euo pipefail
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=1
cargo build --manifest-path rust/Cargo.toml --locked -p rusty-claude-cli --target-dir .web-build/target
mkdir -p .web-runtime
cp .web-build/target/debug/claw .web-runtime/claw
strip .web-runtime/claw
.web-runtime/claw --output-format json version > .web-runtime/native-build.json
