// The functions of etcpak that unity-asset-reader-encode calls, under unmangled names.
//
// Plain exports, not Embind: Embind builds its wrappers from strings at run time, which a page
// whose Content-Security-Policy has no 'unsafe-eval' refuses. src/etcpak.ts passes pointers into
// the WASM heap.
//
// Common to all: the first argument holds whole rows of 4 x 4 blocks, `width` pixels a row (a
// multiple of 4), 4 bytes per pixel, in the channel order of its name: B G R A for ETC, R G B A for
// BC. `blocks` is at least 1: etcpak's loops test it at the end.
//
// ETC2 runs with etcpak's heuristics, its default: only they try the T and H block modes.
#include <emscripten/emscripten.h>
#include <stddef.h>
#include <stdint.h>

#include "ProcessDxtc.hpp"
#include "ProcessRGB.hpp"
#include "bc7enc.h"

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

// BC1 (DXT1), 8 bytes per block. Alpha is ignored, and no block gets a transparent pixel: etcpak
// writes the 3-colour mode only for a block of one colour, without its transparent index.
EMSCRIPTEN_KEEPALIVE void encode_bc1(const uint32_t* rgba, uint64_t* out, uint32_t blocks,
                                     uint32_t width) {
    CompressBc1(rgba, out, blocks, width);
}

// BC3 (DXT5), 16 bytes per block, the alpha half first.
EMSCRIPTEN_KEEPALIVE void encode_bc3(const uint32_t* rgba, uint64_t* out, uint32_t blocks,
                                     uint32_t width) {
    CompressBc3(rgba, out, blocks, width);
}

// BC7, 16 bytes per block. bc7enc's parameters are its defaults but for the two arguments, and for
// the error: its default weighs brightness over colour, which suits photos but not the other data
// textures hold (normals, masks). Equal weights are also faster.
EMSCRIPTEN_KEEPALIVE void encode_bc7(const uint32_t* rgba, uint64_t* out, uint32_t blocks,
                                     uint32_t width, uint32_t max_partitions,
                                     uint32_t uber_level) {
    bc7enc_compress_block_init();  // fills its tables, at the first call only
    bc7enc_compress_block_params params;
    bc7enc_compress_block_params_init(&params);
    bc7enc_compress_block_params_init_linear_weights(&params);
    params.m_max_partitions = max_partitions;
    params.m_uber_level = uber_level;
    CompressBc7(rgba, out, blocks, width, &params);
}
}
