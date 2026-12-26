#!/bin/bash

# Compiles two WASM modules, each with its glue, so an app loads only the encoder it uses:
# - etcpak's ETC and BC encoders and wasm_bindings.cpp to wasm/etcpak.js and wasm/etcpak.wasm;
# - astc-encoder and astcenc_bindings.cpp to wasm/astcenc.js and wasm/astcenc.wasm.
# Needs Docker, and the submodules:
# git submodule update --init packages/encode/etcpak packages/encode/astc-encoder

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
if [ ! -f "$PACKAGE_ROOT/astc-encoder/Source/astcenc.h" ]; then
    echo "astc-encoder/ is empty. Run: git submodule update --init packages/encode/astc-encoder" >&2
    exit 1
fi

# The image packages/decoder/scripts/build-wasm.sh pins, so both WASM packages use one toolchain
# (plan §2). scripts/tests/encode-wasm.test.mjs keeps the two equal.
EMSDK_IMAGE="emscripten/emsdk:4.0.7@sha256:8acec700a48dbff5250afc1e3ee545b7c002b689043ee82c277de6481a237fd7"

mkdir -p "$PACKAGE_ROOT/wasm"

# The encoder sources only, none of the two applications: astcenc_*.cpp is the library that
# astc-encoder's Source/cmake_core.cmake lists, astcenccli_*.cpp the tool. No -msimd128: this is the
# scalar code of both, which runs wherever WASM does. No pthreads (plan D6). NDEBUG leaves out the
# debug checks of astc-encoder.
# patch-glue.mjs runs in the container, because the files the container wrote belong to its user.
docker run --rm -v "$PACKAGE_ROOT:/project" -w /project "$EMSDK_IMAGE" bash -c '
    set -e
    FLAGS=(
        -O3
        -s WASM=1
        -s ALLOW_MEMORY_GROWTH=1
        -s MODULARIZE=1
        -s EXPORT_NAME="createModule"
        -s EXPORT_ES6=1
        -s ENVIRONMENT=web,worker,node
        -s FILESYSTEM=0
        -s EXPORTED_FUNCTIONS=_malloc,_free
        -s EXPORTED_RUNTIME_METHODS=HEAPU8
        -s INCOMING_MODULE_JS_API=[]
    )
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
        "${FLAGS[@]}" \
        -o wasm/etcpak.js
    node scripts/patch-glue.mjs wasm/etcpak.js
    em++ \
        astc-encoder/Source/astcenc_*.cpp \
        astcenc_bindings.cpp \
        -Iastc-encoder/Source \
        -std=c++14 \
        -DNDEBUG \
        "${FLAGS[@]}" \
        -o wasm/astcenc.js
    node scripts/patch-glue.mjs wasm/astcenc.js
'

ls -l "$PACKAGE_ROOT/wasm"
