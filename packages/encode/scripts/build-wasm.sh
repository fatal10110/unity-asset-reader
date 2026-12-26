#!/bin/bash

# Compiles etcpak's ETC and BC encoders and wasm_bindings.cpp to wasm/etcpak.js and
# wasm/etcpak.wasm.
# Needs Docker, and the submodule: git submodule update --init packages/encode/etcpak

set -euo pipefail

PACKAGE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v docker >/dev/null; then
    echo "Docker is not installed: https://www.docker.com/get-started" >&2
    exit 1
fi
if [ ! -f "$PACKAGE_ROOT/etcpak/ProcessRGB.cpp" ]; then
    echo "etcpak/ is empty. Run: git submodule update --init packages/encode/etcpak" >&2
    exit 1
fi

# The image packages/decoder/scripts/build-wasm.sh pins, so both WASM packages use one toolchain
# (plan §2). scripts/tests/encode-wasm.test.mjs keeps the two equal.
EMSDK_IMAGE="emscripten/emsdk:4.0.7@sha256:8acec700a48dbff5250afc1e3ee545b7c002b689043ee82c277de6481a237fd7"

mkdir -p "$PACKAGE_ROOT/wasm"

# etcpak's encoder sources only, none of its application. No -msimd128: etcpak's SIMD code is for
# x86 and Arm, so this is its scalar code, which runs wherever WASM does. No pthreads (plan D6).
# patch-glue.mjs runs in the container, because the files the container wrote belong to its user.
docker run --rm -v "$PACKAGE_ROOT:/project" -w /project "$EMSDK_IMAGE" bash -c '
    set -e
    em++ \
        etcpak/ProcessRGB.cpp \
        etcpak/ProcessDxtc.cpp \
        etcpak/bc7enc.cpp \
        etcpak/Tables.cpp \
        etcpak/Dither.cpp \
        wasm_bindings.cpp \
        -Ietcpak \
        -std=c++20 \
        -Wno-logical-not-parentheses \
        -O3 \
        -s WASM=1 \
        -s ALLOW_MEMORY_GROWTH=1 \
        -s MODULARIZE=1 \
        -s EXPORT_NAME="createModule" \
        -s EXPORT_ES6=1 \
        -s ENVIRONMENT=web,worker,node \
        -s FILESYSTEM=0 \
        -s EXPORTED_FUNCTIONS=_malloc,_free \
        -s EXPORTED_RUNTIME_METHODS=HEAPU8 \
        -s INCOMING_MODULE_JS_API=[] \
        -o wasm/etcpak.js
    node scripts/patch-glue.mjs
'

ls -l "$PACKAGE_ROOT/wasm"
