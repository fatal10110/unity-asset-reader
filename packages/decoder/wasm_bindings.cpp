// Note: Requires C++17 or newer for Emscripten Embind
#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <stdint.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <vector>

// Include all the decoder headers
#include "bcn.h"
#include "pvrtc.h"
#include "etc.h"
#include "atc.h"
#include "astc.h"
#include "crunch.h"
#include "unitycrunch.h"
#include "color.h"
#include "fp16.h"

using namespace emscripten;

// Helper function to validate dimensions
bool validate_dimensions(uint32_t width, uint32_t height) {
    if (width == 0 || height == 0) {
        return false;
    }
    // Prevent integer overflow in size calculation
    if (width > UINT32_MAX / height || width * height > UINT32_MAX / 4) {
        return false;
    }
    return true;
}

// Copies the JavaScript typed array into `data` in one bulk copy. False when there is no
// array or it holds fewer than `needed` bytes: the decoders have no length parameter, so a
// short input would be read past its end (#387). `padding` zero bytes follow the copy.
static bool read_input(const val& typedArray, uint64_t needed, std::vector<uint8_t>& data,
                       size_t padding = 0) {
    if (typedArray.isNull() || typedArray.isUndefined()) {
        return false;
    }
    const size_t length = typedArray["length"].as<unsigned int>();
    if (length < needed) {
        return false;
    }
    data.resize(length + padding);
    val(typed_memory_view(length, data.data())).call<void>("set", typedArray);
    return true;
}

// Copies `size` bytes out of the WASM heap into a new Uint8Array owned by JavaScript. A bare
// typed_memory_view would point into memory that is freed when the wrapper returns (#387).
static val copy_output(const uint8_t* data, size_t size) {
    return val(typed_memory_view(size, data)).call<val>("slice");
}

// Wrapper for the block decoders. The input must hold every block of the image, blocks of
// block_width x block_height pixels and block_bytes bytes, partial edge blocks included.
// decode_func gets a copy it may change, with `padding` zero bytes after it.
template<typename DecodeFunc>
val decode_blocks(const val& typedArray, uint32_t width, uint32_t height, uint32_t block_width,
                  uint32_t block_height, uint32_t block_bytes, DecodeFunc decode_func,
                  size_t padding = 0) {
    if (!validate_dimensions(width, height)) {
        return val::null();
    }

    // 64-bit: 1x1 ASTC blocks of the largest accepted image need 2^34 bytes.
    const uint64_t blocks_x = (static_cast<uint64_t>(width) + block_width - 1) / block_width;
    const uint64_t blocks_y = (static_cast<uint64_t>(height) + block_height - 1) / block_height;
    std::vector<uint8_t> data;
    if (!read_input(typedArray, blocks_x * blocks_y * block_bytes, data, padding)) {
        return val::null();
    }

    std::vector<uint8_t> output(static_cast<size_t>(width) * height * 4);
    if (!decode_func(data.data(), width, height, reinterpret_cast<uint32_t*>(output.data()))) {
        return val::null();
    }
    return copy_output(output.data(), output.size());
}

// BC decoders
val decode_bc1_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_bc1);
}

// BC3 (DXT5) colour half, always in 4-colour mode (#137). The submodule's decode_bc3
// decodes it with its BC1 block decoder, which switches to 3-colour mode (index 2 =
// midpoint, index 3 = black) when c0 <= c1. That mode belongs to BC1 only: the S3TC spec
// (EXT_texture_compression_s3tc, D3D BC2/BC3) decodes the DXT3/DXT5 colour block as
// though c0 > c1 always. The 565 expansion and integer rounding are the submodule's own
// 4-colour branch, so a c0 > c1 block decodes exactly as before. The fix lives here, not
// in the submodule, which stays pinned to upstream; BC1 keeps the submodule's decoder.
static inline void decode_bc3_color_block(const uint8_t* data, uint32_t* outbuf) {
    uint16_t q0, q1;
    uint32_t indices;
    std::memcpy(&q0, data, 2);
    std::memcpy(&q1, data + 2, 2);
    std::memcpy(&indices, data + 4, 4);
    uint8_t r0, g0, b0, r1, g1, b1;
    rgb565_le(q0, &r0, &g0, &b0);
    rgb565_le(q1, &r1, &g1, &b1);
    const uint_fast32_t c[4] = {
        color(r0, g0, b0, 255),
        color(r1, g1, b1, 255),
        color((r0 * 2 + r1) / 3, (g0 * 2 + g1) / 3, (b0 * 2 + b1) / 3, 255),
        color((r0 + r1 * 2) / 3, (g0 + g1 * 2) / 3, (b0 + b1 * 2) / 3, 255),
    };
    uint_fast32_t d = lton32(indices);
    for (int i = 0; i < 16; i++, d >>= 2)
        outbuf[i] = c[d & 3];
}

// The submodule's decode_bc3 with the colour half above; the alpha half is the
// submodule's decode_bc3_alpha, as before.
static int decode_bc3_four_colour(const uint8_t* data, const long w, const long h,
                                  uint32_t* image) {
    const long num_blocks_x = (w + 3) / 4;
    const long num_blocks_y = (h + 3) / 4;
    uint32_t buffer[16];
    const uint8_t* d = data;
    for (long by = 0; by < num_blocks_y; by++) {
        for (long bx = 0; bx < num_blocks_x; bx++, d += 16) {
            decode_bc3_color_block(d + 8, buffer);
            decode_bc3_alpha(d, buffer, 3);
            copy_block_buffer(bx, by, w, h, 4, 4, buffer, image);
        }
    }
    return 1;
}

val decode_bc3_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_bc3_four_colour);
}

val decode_bc4_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_bc4);
}

val decode_bc5_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_bc5);
}

// BC6H (unsigned), with the format's rule for the largest endpoint (#490). The submodule's
// decode_bc6 widens an endpoint to 16 bits with a special case for the largest value, but
// tests for 1 << (bits - 1), half the range, so dark endpoints became 65535. The D3D11 BC6H
// format and Khronos BPTC say (1 << bits) - 1. The function is static there and the submodule
// stays pinned to upstream, so its block decoder is restated here: the same bit layout,
// interpolation and half float to 8 bit rounding, so blocks without such an endpoint decode
// as before. Reserved modes stay all zero.

// The endpoints of a block: two per subset, for each channel.
enum Bc6hEndpoint : uint8_t { R0, R1, R2, R3, G0, G1, G2, G3, B0, B1, B2, B3 };

// The next `count` bits of the block go to `endpoint`, from bit `shift` up.
struct Bc6hField {
    Bc6hEndpoint endpoint;
    uint8_t count;
    uint8_t shift;
};

struct Bc6hMode {
    uint8_t mode;         // the first two bits, or all five when the second one is set
    bool transformed;     // endpoints 1 to 3 are signed differences from endpoint 0
    bool partitioned;     // two subsets and 3-bit indices, else one and 4-bit indices
    uint8_t endpoint_bits;
    uint8_t delta_bits[3];  // of endpoints 1 to 3, for R, G and B
    Bc6hField fields[24];   // in stream order, up to the first with count 0
};

static const Bc6hMode BC6H_MODES[] = {
    {0, true, true, 10, {5, 5, 5},
     {{G2, 1, 4}, {B2, 1, 4}, {B3, 1, 4}, {R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 5, 0},
       {G3, 1, 4}, {G2, 4, 0}, {G1, 5, 0}, {B3, 1, 0}, {G3, 4, 0}, {B1, 5, 0}, {B3, 1, 1},
       {B2, 4, 0}, {R2, 5, 0}, {B3, 1, 2}, {R3, 5, 0}, {B3, 1, 3}}},
    {1, true, true, 7, {6, 6, 6},
     {{G2, 1, 5}, {G3, 1, 4}, {G3, 1, 5}, {R0, 7, 0}, {B3, 1, 0}, {B3, 1, 1}, {B2, 1, 4},
       {G0, 7, 0}, {B2, 1, 5}, {B3, 1, 2}, {G2, 1, 4}, {B0, 7, 0}, {B3, 1, 3}, {B3, 1, 5},
       {B3, 1, 4}, {R1, 6, 0}, {G2, 4, 0}, {G1, 6, 0}, {G3, 4, 0}, {B1, 6, 0}, {B2, 4, 0},
       {R2, 6, 0}, {R3, 6, 0}}},
    {2, true, true, 11, {5, 4, 4},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 5, 0}, {R0, 1, 10}, {G2, 4, 0}, {G1, 4, 0},
       {G0, 1, 10}, {B3, 1, 0}, {G3, 4, 0}, {B1, 4, 0}, {B0, 1, 10}, {B3, 1, 1}, {B2, 4, 0},
       {R2, 5, 0}, {B3, 1, 2}, {R3, 5, 0}, {B3, 1, 3}}},
    {3, false, false, 10, {10, 10, 10},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 10, 0}, {G1, 10, 0}, {B1, 10, 0}}},
    {6, true, true, 11, {4, 5, 4},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 4, 0}, {R0, 1, 10}, {G3, 1, 4}, {G2, 4, 0},
       {G1, 5, 0}, {G0, 1, 10}, {G3, 4, 0}, {B1, 4, 0}, {B0, 1, 10}, {B3, 1, 1}, {B2, 4, 0},
       {R2, 4, 0}, {B3, 1, 0}, {B3, 1, 2}, {R3, 4, 0}, {G2, 1, 4}, {B3, 1, 3}}},
    {7, true, false, 11, {9, 9, 9},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 9, 0}, {R0, 1, 10}, {G1, 9, 0}, {G0, 1, 10},
       {B1, 9, 0}, {B0, 1, 10}}},
    {10, true, true, 11, {4, 4, 5},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 4, 0}, {R0, 1, 10}, {B2, 1, 4}, {G2, 4, 0},
       {G1, 4, 0}, {G0, 1, 10}, {B3, 1, 0}, {G3, 4, 0}, {B1, 5, 0}, {B0, 1, 10}, {B2, 4, 0},
       {R2, 4, 0}, {B3, 1, 1}, {B3, 1, 2}, {R3, 4, 0}, {B3, 1, 4}, {B3, 1, 3}}},
    {11, true, false, 12, {8, 8, 8},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 8, 0}, {R0, 1, 11}, {R0, 1, 10}, {G1, 8, 0},
       {G0, 1, 11}, {G0, 1, 10}, {B1, 8, 0}, {B0, 1, 11}, {B0, 1, 10}}},
    {14, true, true, 9, {5, 5, 5},
     {{R0, 9, 0}, {B2, 1, 4}, {G0, 9, 0}, {G2, 1, 4}, {B0, 9, 0}, {B3, 1, 4}, {R1, 5, 0},
       {G3, 1, 4}, {G2, 4, 0}, {G1, 5, 0}, {B3, 1, 0}, {G3, 4, 0}, {B1, 5, 0}, {B3, 1, 1},
       {B2, 4, 0}, {R2, 5, 0}, {B3, 1, 2}, {R3, 5, 0}, {B3, 1, 3}}},
    {15, true, false, 16, {4, 4, 4},
     {{R0, 10, 0}, {G0, 10, 0}, {B0, 10, 0}, {R1, 4, 0}, {R0, 1, 15}, {R0, 1, 14}, {R0, 1, 13},
       {R0, 1, 12}, {R0, 1, 11}, {R0, 1, 10}, {G1, 4, 0}, {G0, 1, 15}, {G0, 1, 14}, {G0, 1, 13},
       {G0, 1, 12}, {G0, 1, 11}, {G0, 1, 10}, {B1, 4, 0}, {B0, 1, 15}, {B0, 1, 14}, {B0, 1, 13},
       {B0, 1, 12}, {B0, 1, 11}, {B0, 1, 10}}},
    {18, true, true, 8, {6, 5, 5},
     {{R0, 8, 0}, {G3, 1, 4}, {B2, 1, 4}, {G0, 8, 0}, {B3, 1, 2}, {G2, 1, 4}, {B0, 8, 0},
       {B3, 1, 3}, {B3, 1, 4}, {R1, 6, 0}, {G2, 4, 0}, {G1, 5, 0}, {B3, 1, 0}, {G3, 4, 0},
       {B1, 5, 0}, {B3, 1, 1}, {B2, 4, 0}, {R2, 6, 0}, {R3, 6, 0}}},
    {22, true, true, 8, {5, 6, 5},
     {{R0, 8, 0}, {B3, 1, 0}, {B2, 1, 4}, {G0, 8, 0}, {G2, 1, 5}, {G2, 1, 4}, {B0, 8, 0},
       {G3, 1, 5}, {B3, 1, 4}, {R1, 5, 0}, {G3, 1, 4}, {G2, 4, 0}, {G1, 6, 0}, {G3, 4, 0},
       {B1, 5, 0}, {B3, 1, 1}, {B2, 4, 0}, {R2, 5, 0}, {B3, 1, 2}, {R3, 5, 0}, {B3, 1, 3}}},
    {26, true, true, 8, {5, 5, 6},
     {{R0, 8, 0}, {B3, 1, 1}, {B2, 1, 4}, {G0, 8, 0}, {B2, 1, 5}, {G2, 1, 4}, {B0, 8, 0},
       {B3, 1, 5}, {B3, 1, 4}, {R1, 5, 0}, {G3, 1, 4}, {G2, 4, 0}, {G1, 5, 0}, {B3, 1, 0},
       {G3, 4, 0}, {B1, 6, 0}, {B2, 4, 0}, {R2, 5, 0}, {B3, 1, 2}, {R3, 5, 0}, {B3, 1, 3}}},
    {30, false, true, 6, {6, 6, 6},
     {{R0, 6, 0}, {G3, 1, 4}, {B3, 1, 0}, {B3, 1, 1}, {B2, 1, 4}, {G0, 6, 0}, {G2, 1, 5},
       {B2, 1, 5}, {B3, 1, 2}, {G2, 1, 4}, {B0, 6, 0}, {G3, 1, 5}, {B3, 1, 3}, {B3, 1, 5},
       {B3, 1, 4}, {R1, 6, 0}, {G2, 4, 0}, {G1, 6, 0}, {G3, 4, 0}, {B1, 6, 0}, {B2, 4, 0},
       {R2, 6, 0}, {R3, 6, 0}}},
};

// The two-subset partitions: bit i is the subset of pixel i.
static const uint16_t BC6H_PARTITIONS[32] = {
    0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80,
    0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
    0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce,
    0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
};

// The pixel of subset 1 whose index has one bit less; in subset 0 it is pixel 0.
static const uint8_t BC6H_ANCHORS[32] = {
    15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15,
    15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
};

static const uint8_t BC6H_WEIGHTS_3[8] = {0, 9, 18, 27, 37, 46, 55, 64};
static const uint8_t BC6H_WEIGHTS_4[16] = {0,  4,  9,  13, 17, 21, 26, 30,
                                           34, 38, 43, 47, 51, 55, 60, 64};

// Reads `count` bits (at most 10) of the 16-byte block at bit `pos` and moves `pos` past them.
static inline uint32_t bc6h_read(const uint8_t* data, uint32_t& pos, uint32_t count) {
    uint32_t value = 0;
    for (uint32_t i = 0; i < count; i++, pos++)
        value |= (data[pos >> 3] >> (pos & 7) & 1u) << i;
    return value;
}

static inline uint32_t bc6h_unquantize(uint32_t value, uint32_t bits) {
    if (bits >= 15 || value == 0)
        return value;
    if (value == (1u << bits) - 1)
        return 0xffff;
    return ((value << 15) + 0x4000) >> (bits - 1);
}

static inline uint8_t bc6h_half_to_u8(uint16_t half) {
    // Never negative, infinite or NaN: the largest value is 0x7bff.
    return static_cast<uint8_t>(std::fmin(std::round(fp16_ieee_to_fp32_value(half) * 255), 255.0f));
}

static void decode_bc6h_block(const uint8_t* data, uint32_t* outbuf) {
    uint32_t pos = 0;
    uint32_t mode_bits = bc6h_read(data, pos, 2);
    if (mode_bits & 2)
        mode_bits |= bc6h_read(data, pos, 3) << 2;
    const Bc6hMode* mode = nullptr;
    for (const Bc6hMode& m : BC6H_MODES)
        if (m.mode == mode_bits)
            mode = &m;
    if (!mode) {
        std::memset(outbuf, 0, 16 * 4);
        return;
    }

    uint32_t ep[12] = {};
    for (const Bc6hField& f : mode->fields)
        ep[f.endpoint] |= bc6h_read(data, pos, f.count) << f.shift;

    const uint32_t bits = mode->endpoint_bits;
    for (int channel = 0; channel < 3; channel++) {
        uint32_t* e = ep + channel * 4;
        if (mode->transformed) {
            const uint32_t sign = 1u << (mode->delta_bits[channel] - 1);
            for (int i = 1; i < 4; i++)
                e[i] = (e[0] + (e[i] ^ sign) - sign) & ((1u << bits) - 1);
        }
        for (int i = 0; i < 4; i++)
            e[i] = bc6h_unquantize(e[i], bits);
    }

    const uint32_t partition = mode->partitioned ? bc6h_read(data, pos, 5) : 0;
    const uint32_t subsets = mode->partitioned ? BC6H_PARTITIONS[partition] : 0;
    const uint32_t index_bits = mode->partitioned ? 3 : 4;
    const uint8_t* weights = mode->partitioned ? BC6H_WEIGHTS_3 : BC6H_WEIGHTS_4;
    for (uint32_t i = 0; i < 16; i++) {
        const uint32_t subset = subsets >> i & 1;
        const bool anchor = i == (subset ? BC6H_ANCHORS[partition] : 0);
        const uint32_t weight = weights[bc6h_read(data, pos, index_bits - anchor)];
        uint8_t rgb[3];
        for (int channel = 0; channel < 3; channel++) {
            const uint32_t* e = ep + channel * 4 + subset * 2;
            const uint32_t value = (e[0] * (64 - weight) + e[1] * weight + 32) >> 6;
            rgb[channel] = bc6h_half_to_u8(static_cast<uint16_t>(value * 31 >> 6));
        }
        outbuf[i] = color(rgb[0], rgb[1], rgb[2], 255);
    }
}

static int decode_bc6h_unsigned(const uint8_t* data, uint32_t w, uint32_t h, uint32_t* image) {
    const uint32_t num_blocks_x = (w + 3) / 4;
    const uint32_t num_blocks_y = (h + 3) / 4;
    uint32_t buffer[16];
    for (uint32_t by = 0; by < num_blocks_y; by++) {
        for (uint32_t bx = 0; bx < num_blocks_x; bx++, data += 16) {
            decode_bc6h_block(data, buffer);
            copy_block_buffer(bx, by, w, h, 4, 4, buffer, image);
        }
    }
    return 1;
}

val decode_bc6_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_bc6h_unsigned);
}

val decode_bc7_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_bc7);
}

// ETC decoders
val decode_etc1_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_etc1);
}

val decode_etc2_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_etc2);
}

val decode_etc2a1_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_etc2a1);
}

val decode_etc2a8_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_etc2a8);
}

// EAC decoders
val decode_eacr_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_eacr);
}

val decode_eacr_signed_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_eacr_signed);
}

val decode_eacrg_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_eacrg);
}

val decode_eacrg_signed_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_eacrg_signed);
}

// ATC decoders
val decode_atc_rgb4_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 8, decode_atc_rgb4);
}

val decode_atc_rgba8_wrapper(val typedArray, uint32_t width, uint32_t height) {
    return decode_blocks(typedArray, width, height, 4, 4, 16, decode_atc_rgba8);
}

// PVRTC decoder (special case with is2bpp parameter)
val decode_pvrtc_wrapper(val typedArray, uint32_t width, uint32_t height, bool is2bpp) {
    return decode_blocks(typedArray, width, height, is2bpp ? 8 : 4, 4, 8,
                         [is2bpp](const uint8_t* data, long w, long h, uint32_t* image) {
                             return decode_pvrtc(data, w, h, image, is2bpp ? 1 : 0);
                         });
}

// True when the format calls the 16-byte ASTC block an illegal encoding (Khronos Data Format
// Specification, ASTC chapter, "Illegal Encodings"). The submodule only knows the reserved block
// modes: for the rest it can read outside the block and use fields it never set, so the pixels
// depended on the blocks decoded before (#426). The check lives here, not in the
// submodule, which stays pinned to upstream. The fields are read as its decode_block_params does.
static bool astc_block_is_illegal(const uint8_t* block, uint32_t block_width,
                                  uint32_t block_height) {
    const uint32_t mode = block[0] | block[1] << 8;
    if ((mode & 0x1ff) == 0x1fc) {
        // Void extent (one colour): its two reserved bits are set, and in S and in T the low
        // coordinate is below the high one, unless all four are all ones (no extent given).
        if ((mode & 0xc00) != 0xc00) {
            return true;
        }
        uint64_t bits;
        std::memcpy(&bits, block, 8);
        const uint32_t low_s = bits >> 12 & 0x1fff;
        const uint32_t high_s = bits >> 25 & 0x1fff;
        const uint32_t low_t = bits >> 38 & 0x1fff;
        const uint32_t high_t = bits >> 51;
        return (low_s >= high_s || low_t >= high_t) && bits >> 12 != 0xfffffffffffff;
    }
    if ((mode & 0xf) == 0 || (mode & 0x1c3) == 0x1c0) {
        return true;
    }

    // Block mode: weight grid size, weight range, one or two weight planes.
    const uint32_t a = mode >> 5 & 3;
    const uint32_t b = mode >> 7 & 3;
    uint32_t high_precision = mode >> 9 & 1;
    uint32_t planes = (mode >> 10 & 1) + 1;
    uint32_t range = mode >> 4 & 1;
    uint32_t width, height;
    if (mode & 3) {
        range |= (mode & 3) << 1;
        switch (mode >> 2 & 3) {
        case 0:
            width = b + 4;
            height = a + 2;
            break;
        case 1:
            width = b + 8;
            height = a + 2;
            break;
        case 2:
            width = a + 2;
            height = b + 8;
            break;
        default:
            width = b & 2 ? (b & 1) + 2 : a + 2;
            height = b & 2 ? a + 2 : (b & 1) + 6;
        }
    } else {
        range |= mode >> 1 & 6;
        switch (b) {
        case 0:
            width = 12;
            height = a + 2;
            break;
        case 1:
            width = a + 2;
            height = 12;
            break;
        case 2:
            // Bits 9 and 10 hold the height here.
            width = a + 6;
            height = (mode >> 9 & 3) + 6;
            high_precision = 0;
            planes = 1;
            break;
        default:
            width = a & 1 ? 10 : 6;
            height = a & 1 ? 6 : 10;
        }
    }

    const uint32_t weights = width * height * planes;
    if (weights > 64) {
        return true;
    }
    // Weight ranges 2-7 of low, then of high precision: each weight is a number of plain bits,
    // plus a trit (8 bits per 5 weights) or a quint (7 bits per 3 weights).
    static const uint8_t BITS[] = {1, 0, 2, 0, 1, 3, 1, 2, 4, 2, 3, 5};
    static const uint8_t TRITS[] = {0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0};
    static const uint8_t QUINTS[] = {0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0};
    const uint32_t r = range - 2 + high_precision * 6;
    const uint32_t weight_bits = weights * BITS[r] + (weights * TRITS[r] * 8 + 4) / 5 +
                                 (weights * QUINTS[r] * 7 + 2) / 3;
    if (weight_bits > 96 || weight_bits < 24) {
        return true;
    }
    if (width > block_width || height > block_height) {
        return true;
    }

    // Endpoint modes: a mode of class c (its two high bits) takes 2 * (c + 1) values.
    const uint32_t partitions = (mode >> 11 & 3) + 1;
    uint32_t values, config_bits;
    if (partitions == 1) {
        values = ((block[1] >> 7 | (block[2] & 1) << 1) + 1) * 2;
        config_bits = 17;
    } else {
        const uint32_t selector = block[2] >> 7 | (block[3] & 1) << 1;
        if (selector == 0) {
            // One mode for all partitions.
            values = ((block[3] >> 3 & 3) + 1) * 2 * partitions;
            config_bits = 29;
        } else {
            // One class bit per partition, added to the class selector - 1.
            values = selector * 2 * partitions;
            for (uint32_t i = 0; i < partitions; i++) {
                values += (block[3] >> (i + 1) & 1) * 2;
            }
            config_bits = 25 + partitions * 3;
        }
    }
    if (values > 18) {
        return true;
    }
    // Less than ceil(13 * values / 5) bits would need a range below 0..5, the smallest there is.
    const uint32_t plane_bits = planes == 2 ? 2 : 0;
    if (config_bits + plane_bits + weight_bits + (values * 13 + 4) / 5 > 128) {
        return true;
    }
    return planes == 2 && partitions == 4;
}

// The submodule's decode_astc, with every illegal block of `data` replaced by an all-zero one: a
// reserved block mode, which it decodes to the format's error colour, magenta.
static int decode_astc_checked(uint8_t* data, const long w, const long h, const int bw,
                               const int bh, uint32_t* image) {
    const long num_blocks = ((w + bw - 1) / bw) * ((h + bh - 1) / bh);
    for (long i = 0; i < num_blocks; i++) {
        uint8_t* block = data + i * 16;
        if (astc_block_is_illegal(block, bw, bh)) {
            std::memset(block, 0, 16);
        }
    }
    return decode_astc(data, w, h, bw, bh, image);
}

// The submodule reads weights with 4-byte loads, up to 3 bytes past the last block.
static const size_t ASTC_PADDING = 3;

// ASTC decoder (special case with block dimensions)
val decode_astc_wrapper(val typedArray, uint32_t width, uint32_t height, 
                        uint32_t block_width, uint32_t block_height) {
    if (block_width == 0 || block_height == 0 || block_width > 12 || block_height > 12) {
        return val::null();
    }
    return decode_blocks(typedArray, width, height, block_width, block_height, 16,
                         [=](uint8_t* data, long w, long h, uint32_t* image) {
                             return decode_astc_checked(data, w, h, block_width, block_height,
                                                        image);
                         },
                         ASTC_PADDING);
}

// Offsets in a Crunch file's header (crn_header in both crn_decomp.h; big-endian). It is read here
// because the two crn_decomp.h, which declare it, cannot be included together.
static const size_t CRN_WIDTH = 12;            // 2 bytes, as the height
static const size_t CRN_HEIGHT = 14;
static const size_t CRN_LEVELS = 16;           // 1 byte, as the faces and the format
static const size_t CRN_FACES = 17;
static const size_t CRN_FORMAT = 18;
static const size_t CRN_COLOR_ENDPOINTS = 33;  // palettes: offset (3 bytes), size (3), count (2)
static const size_t CRN_COLOR_SELECTORS = 41;
static const size_t CRN_ALPHA_ENDPOINTS = 49;
static const size_t CRN_ALPHA_SELECTORS = 57;
static const size_t CRN_TABLES_SIZE = 65;      // 2 bytes
static const size_t CRN_TABLES_OFFSET = 67;    // 3 bytes
static const size_t CRN_LEVEL_OFFSETS = 70;    // 4 bytes for each level

// The last format (crn_format) each unpacker has: DXT5A in the original crunch, whose ETC1 is a
// name only, and ETC2AS in Unity's.
static const uint8_t CRN_LAST_FORMAT = 9;
static const uint8_t CRN_LAST_FORMAT_UNITY = 14;

static const uint32_t CRN_MAX_LEVELS = 16;     // cCRNMaxLevels

static uint32_t read_be(const std::vector<uint8_t>& data, size_t offset, size_t bytes) {
    uint32_t value = 0;
    for (size_t i = 0; i < bytes; i++) {
        value = value << 8 | data[offset + i];
    }
    return value;
}

// Whether the Crunch file `data` has mip level `level`, and everything its header says of that
// level lies inside the file. The unpackers check none of it, and read or write out of bounds
// (#347, #480). `level` is a double, so a negative or fractional one is refused, not converted.
// The checksums are not compared: the unpackers never did, so a file with a wrong one that
// unpacks today still does.
static bool can_unpack_crunch(const std::vector<uint8_t>& data, double level,
                              uint8_t last_format) {
    const uint64_t size = data.size();
    if (size < CRN_LEVEL_OFFSETS) {
        return false;
    }
    const uint32_t levels = data[CRN_LEVELS];
    if (levels > CRN_MAX_LEVELS ||
        !(level >= 0 && level < levels && level == std::floor(level)) ||
        size < CRN_LEVEL_OFFSETS + levels * 4) {
        return false;
    }
    // The unpackers write each face to its own buffer, and get one buffer.
    if (data[CRN_FACES] != 1 || data[CRN_FORMAT] > last_format) {
        return false;
    }

    const auto inside = [&](uint64_t offset, uint64_t bytes) {
        return bytes > 0 && offset + bytes <= size;
    };
    const auto palette_inside = [&](size_t field) {
        return inside(read_be(data, field, 3), read_be(data, field + 3, 3));
    };
    // The endpoint count says whether the file has the pair of palettes.
    if (read_be(data, CRN_COLOR_ENDPOINTS + 6, 2) != 0 &&
        !(palette_inside(CRN_COLOR_ENDPOINTS) && palette_inside(CRN_COLOR_SELECTORS))) {
        return false;
    }
    if (read_be(data, CRN_ALPHA_ENDPOINTS + 6, 2) != 0 &&
        !(palette_inside(CRN_ALPHA_ENDPOINTS) && palette_inside(CRN_ALPHA_SELECTORS))) {
        return false;
    }
    if (!inside(read_be(data, CRN_TABLES_OFFSET, 3), read_be(data, CRN_TABLES_SIZE, 2))) {
        return false;
    }

    // A level's data ends where the next level's starts, the last one's at the end of the file.
    const uint32_t index = static_cast<uint32_t>(level);
    const uint64_t start = read_be(data, CRN_LEVEL_OFFSETS + index * 4, 4);
    const uint64_t end =
        index + 1 < levels ? read_be(data, CRN_LEVEL_OFFSETS + (index + 1) * 4, 4) : size;
    if (start >= end || end > size) {
        return false;
    }

    const uint32_t width = read_be(data, CRN_WIDTH, 2);
    const uint32_t height = read_be(data, CRN_HEIGHT, 2);
    if (width == 0 || height == 0) {
        return false;
    }
    const uint64_t blocks_x = (std::max<uint64_t>(1, width >> index) + 3) / 4;
    const uint64_t blocks_y = (std::max<uint64_t>(1, height >> index) + 3) / 4;
    const uint64_t blocks = blocks_x * blocks_y;
    // Every block has a selector symbol of its own, of at least one bit. So a size the level's
    // data cannot fill is refused before its memory is allocated. The unpackers work the output
    // size out in 32 bits, at up to 16 bytes a block.
    return blocks <= (end - start) * 8 && blocks * 16 <= UINT32_MAX;
}

// crnd reports a failed CRND_ASSERT with puts() and goes on, reading or writing out of bounds: a
// damaged bit stream logged a line per symbol and could spoil the heap for later calls (#480).
// Nothing else here calls puts(), so this one, linked instead of the C library's, stops the
// unpacker. src/index.ts turns the trap into null and drops the module.
extern "C" int puts(const char*) {
    __builtin_trap();
}

// Wrapper for the Crunch unpackers.
template<typename UnpackFunc>
val unpack_generic(const val& typedArray, double level, uint8_t last_format,
                   UnpackFunc unpack_func) {
    std::vector<uint8_t> data;
    if (!read_input(typedArray, 1, data) || !can_unpack_crunch(data, level, last_format)) {
        return val::null();
    }

    void* ret = nullptr;
    uint32_t ret_size = 0;
    const bool ok = unpack_func(data.data(), data.size(), static_cast<uint32_t>(level), &ret,
                                &ret_size);
    // Allocated with new[] by the unpacker, which leaves it set when it fails later on.
    const std::unique_ptr<uint8_t[]> owned(static_cast<uint8_t*>(ret));
    return ok ? copy_output(owned.get(), ret_size) : val::null();
}

val unpack_crunch_wrapper(val typedArray) {
    return unpack_generic(typedArray, 0, CRN_LAST_FORMAT, crunch_unpack_level);
}

val unpack_crunch_level_wrapper(val typedArray, double level) {
    return unpack_generic(typedArray, level, CRN_LAST_FORMAT, crunch_unpack_level);
}

val unpack_unity_crunch_wrapper(val typedArray) {
    return unpack_generic(typedArray, 0, CRN_LAST_FORMAT_UNITY, unity_crunch_unpack_level);
}

val unpack_unity_crunch_level_wrapper(val typedArray, double level) {
    return unpack_generic(typedArray, level, CRN_LAST_FORMAT_UNITY, unity_crunch_unpack_level);
}

// Emscripten bindings
EMSCRIPTEN_BINDINGS(texture2ddecoder) {
    function("decode_bc1", &decode_bc1_wrapper);
    function("decode_bc3", &decode_bc3_wrapper);
    function("decode_bc4", &decode_bc4_wrapper);
    function("decode_bc5", &decode_bc5_wrapper);
    function("decode_bc6", &decode_bc6_wrapper);
    function("decode_bc7", &decode_bc7_wrapper);
    function("decode_pvrtc", &decode_pvrtc_wrapper);
    function("decode_etc1", &decode_etc1_wrapper);
    function("decode_etc2", &decode_etc2_wrapper);
    function("decode_etc2a1", &decode_etc2a1_wrapper);
    function("decode_etc2a8", &decode_etc2a8_wrapper);
    function("decode_eacr", &decode_eacr_wrapper);
    function("decode_eacr_signed", &decode_eacr_signed_wrapper);
    function("decode_eacrg", &decode_eacrg_wrapper);
    function("decode_eacrg_signed", &decode_eacrg_signed_wrapper);
    function("decode_atc_rgb4", &decode_atc_rgb4_wrapper);
    function("decode_atc_rgba8", &decode_atc_rgba8_wrapper);
    function("decode_astc", &decode_astc_wrapper);
    function("unpack_crunch", &unpack_crunch_wrapper);
    function("unpack_crunch", &unpack_crunch_level_wrapper);
    function("unpack_unity_crunch", &unpack_unity_crunch_wrapper);
    function("unpack_unity_crunch", &unpack_unity_crunch_level_wrapper);
}

