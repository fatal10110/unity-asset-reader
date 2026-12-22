#!/bin/sh
# Sets up a new lane, review or gate worktree of a lanewright run (worktreeSetup in
# .lanewright/profile.json). Runs from the worktree root.
#
# Installs the dependencies, and copies the shared decoder WASM build when there is one: the build
# needs Docker and takes minutes, and without it the texture decode tests skip locally.
set -eu

npm ci --no-audit --no-fund

primary=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
shared="$(dirname "$primary")/unity-asset-reader-ref/decoder-wasm"
wasm=packages/decoder/wasm
if [ -f "$shared/texture2ddecoder.wasm" ] && [ ! -f "$wasm/texture2ddecoder.wasm" ]; then
  mkdir -p "$wasm"
  cp "$shared/texture2ddecoder.js" "$shared/texture2ddecoder.wasm" "$wasm/"
fi
