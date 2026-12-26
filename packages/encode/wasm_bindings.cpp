// The functions of etcpak that unity-asset-reader-encode calls, under unmangled names.
//
// Plain exports, not Embind: Embind builds its wrappers from strings at run time, which a page
// whose Content-Security-Policy has no 'unsafe-eval' refuses. src/etc.ts passes pointers into the
// WASM heap.
//
// Common to all three: `bgra` holds whole rows of 4 x 4 blocks, `width` pixels a row (a multiple
// of 4), 4 bytes per pixel B G R A. `blocks` is at least 1: etcpak's loops test it at the end.
//
// ETC2 runs with etcpak's heuristics, its default: only they try the T and H block modes.
#include <emscripten/emscripten.h>
#include <stddef.h>
#include <stdint.h>

#include "ProcessRGB.hpp"

extern "C" {

// ETC1, 8 bytes per block. Alpha is ignored.
EMSCRIPTEN_KEEPALIVE void encode_etc1_rgb(const uint32_t* bgra, uint64_t* out, uint32_t blocks,
                                          uint32_t width) {
    CompressEtc1Rgb(bgra, out, blocks, width);
}

// ETC2 RGB, 8 bytes per block. Alpha is ignored.
EMSCRIPTEN_KEEPALIVE void encode_etc2_rgb(const uint32_t* bgra, uint64_t* out, uint32_t blocks,
                                          uint32_t width) {
    CompressEtc2Rgb(bgra, out, blocks, width, true);
}

// ETC2 RGB with EAC alpha, 16 bytes per block, the alpha half first.
EMSCRIPTEN_KEEPALIVE void encode_etc2_rgba8(const uint32_t* bgra, uint64_t* out, uint32_t blocks,
                                            uint32_t width) {
    CompressEtc2Rgba(bgra, out, blocks, width, true);
}
}
