// The functions of astc-encoder that unity-asset-reader-encode calls, under unmangled names.
//
// A WASM of its own, so who writes no ASTC does not download it. Plain exports for the reason
// wasm_bindings.cpp gives; src/astcenc.ts passes pointers into the WASM heap.
//
// The profile is LDR with linear colour. The LDR profile for sRGB differs only in how a block is
// rounded, and Unity's format value does not say which of the two a texture is sampled with.
#include <emscripten/emscripten.h>
#include <stddef.h>
#include <stdint.h>

#include "astcenc.h"

extern "C" {

// An encoder for blocks of this size, or null when astc-encoder refuses. `quality` is one of its
// ASTCENC_PRE_* values, 0 to 100. Free it with astc_close.
EMSCRIPTEN_KEEPALIVE astcenc_context* astc_open(uint32_t block_width, uint32_t block_height,
                                                float quality) {
    astcenc_config config;
    if (astcenc_config_init(ASTCENC_PRF_LDR, block_width, block_height, 1, quality, 0, &config) !=
        ASTCENC_SUCCESS) {
        return nullptr;
    }
    astcenc_context* context = nullptr;
    astcenc_context_alloc(&config, 1, &context, nullptr);  // Leaves null on an error.
    return context;
}

// Encodes `height` rows of `width` R G B A pixels to 16 bytes per block. Blocks past the right edge
// or the last row repeat the edge pixels. Returns an astcenc_error, 0 for success.
EMSCRIPTEN_KEEPALIVE int astc_encode(astcenc_context* context, uint8_t* rgba, uint32_t width,
                                     uint32_t height, uint8_t* out, size_t out_bytes) {
    void* slice = rgba;
    astcenc_image image = {width, height, 1, ASTCENC_TYPE_U8, &slice};
    const astcenc_swizzle swizzle = {ASTCENC_SWZ_R, ASTCENC_SWZ_G, ASTCENC_SWZ_B, ASTCENC_SWZ_A};
    const astcenc_error error =
        astcenc_compress_image(context, &image, &swizzle, out, out_bytes, 0);
    astcenc_compress_reset(context);  // Needed before the context takes another image.
    return error;
}

EMSCRIPTEN_KEEPALIVE void astc_close(astcenc_context* context) {
    astcenc_context_free(context);
}
}
