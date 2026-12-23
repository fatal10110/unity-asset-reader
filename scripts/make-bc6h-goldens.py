#!/usr/bin/env python3
"""Record Microsoft's half floats of generated BC6H blocks of every mode (#490, #508).

For the pixels of generated unsigned BC6H blocks, and only those, the oracle is
`D3DXDecodeBC6HU` of microsoft/DirectXTex (MIT) at the revision below (plan
section 5, revision 2026-12-23f): AssetStudio's Texture2DDecoder turns an
endpoint at half its range into the largest value. This script fetches the
decoder and the headers it needs into a scratch directory outside the
repository, compiles them with the harness below and writes
`fixtures/bc6h-block-goldens.json`. None of that source is committed. Nothing
here runs this library (R12).

The blocks are not a texture anyone made: they are SHAKE-256 output, named by
the case, with the mode bits set, and in the first ones of each mode the first
endpoint's red value too. A rerun writes the same file.

  python3 scripts/make-bc6h-goldens.py --work <scratch dir outside the repository>
"""

import argparse
import base64
import hashlib
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
GOLDEN = ROOT / "fixtures" / "bc6h-block-goldens.json"
# Repository -> the commit to build. The decoder is in the first, the others are headers.
SOURCES = {
    "https://github.com/microsoft/DirectXTex": "95231b6eec2af31d74ef71454059efcac9402849",
    "https://github.com/microsoft/DirectXMath": "d9639569f69b0c3557ccfeeccca0c84f251555ab",
    "https://github.com/microsoft/DirectX-Headers": "364a2f4446b845e2046b3121a5d315e9e4e12f78",
    # For one header, SAL below, which DirectXMath needs outside Windows.
    "https://github.com/dotnet/runtime": "bf5e279d9239bfef5bb1b8d6212f1b971c434606",
}
SAL = "src/coreclr/pal/inc/rt/sal.h"
INCLUDES = [
    "DirectXTex/DirectXTex", "DirectXMath/Inc", "DirectX-Headers/include",
    "DirectX-Headers/include/directx", "DirectX-Headers/include/wsl/stubs", "sal",
]
# Mode bits -> the bit positions of the first endpoint's red value, least significant
# first (D3D11 "BC6H Format", the rw column). Its length is the mode's endpoint size.
# The 14 modes of the format; the other four 5-bit values are reserved.
RED = {
    0: [*range(5, 15)],
    1: [*range(5, 12)],
    2: [*range(5, 15), 40],
    3: [*range(5, 15)],
    6: [*range(5, 15), 39],
    7: [*range(5, 15), 44],
    10: [*range(5, 15), 39],
    11: [*range(5, 15), 44, 43],
    14: [*range(5, 14)],
    15: [*range(5, 15), 44, 43, 42, 41, 40, 39],
    18: [*range(5, 13)],
    22: [*range(5, 13)],
    26: [*range(5, 13)],
    30: [*range(5, 11)],
}
BLOCKS = 16  # per mode

HARNESS = r"""
// Written by scripts/make-bc6h-goldens.py. Reads one block per line as hex, writes its 16
// pixels' R, G and B half floats, in the same order, as hex of little-endian 16-bit values.
#include "DirectXTexP.h"
#include "BC.h"
#include <cstdio>
#include <iostream>
#include <string>

int main()
{
    std::string hex;
    while (std::cin >> hex)
    {
        uint8_t block[16];
        if (hex.size() != 32) return 1;
        for (size_t i = 0; i < 16; i++)
            block[i] = static_cast<uint8_t>(std::stoul(hex.substr(2 * i, 2), nullptr, 16));
        DirectX::XMVECTOR pixels[16];
        DirectX::D3DXDecodeBC6HU(pixels, block);
        for (const DirectX::XMVECTOR& pixel : pixels)
        {
            DirectX::XMFLOAT4 rgba;
            DirectX::XMStoreFloat4(&rgba, pixel);
            for (float value : {rgba.x, rgba.y, rgba.z})
            {
                // The decoder widened a half float, so this is exact.
                const uint16_t half = DirectX::PackedVector::XMConvertFloatToHalf(value);
                if (DirectX::PackedVector::XMConvertHalfToFloat(half) != value)
                {
                    std::fprintf(stderr, "not a half float\n");
                    return 1;
                }
                std::printf("%02x%02x", half & 0xff, half >> 8);
            }
        }
        std::printf("\n");
    }
    return 0;
}
"""


def block(mode, n):
    """Block `n` of `mode`: SHAKE-256 bytes, the mode bits, and for n < 4 the red value."""
    bits = int.from_bytes(hashlib.shake_256(f"bc6h mode {mode} {n}".encode()).digest(16), "little")
    # Modes 0 and 1 are two bits long, the others five.
    size = 2 if mode < 2 else 5
    bits = bits >> size << size | mode
    positions = RED[mode]
    half = 1 << (len(positions) - 1)
    values = [half - 1, half, half + 1, 2 * half - 1]
    if n < len(values):
        for i, position in enumerate(positions):
            bits = bits & ~(1 << position) | (values[n] >> i & 1) << position
    return bits.to_bytes(16, "little")


def build(work):
    """Fetch SOURCES into `work` and compile the harness; its path."""
    for repository, revision in SOURCES.items():
        clone = work / repository.rsplit("/", 1)[1]
        clone.mkdir(parents=True, exist_ok=True)

        def git(*args):
            return subprocess.run(["git", "-C", str(clone), *args], check=True,
                                  stdout=subprocess.PIPE).stdout

        git("init", "--quiet")
        if clone.name == "runtime":
            # A large repository: only the commit and its trees; `git show` fetches the file.
            git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", repository, revision)
            (work / "sal").mkdir(exist_ok=True)
            (work / "sal" / "sal.h").write_bytes(git("show", f"{revision}:{SAL}"))
        else:
            git("fetch", "--quiet", "--depth", "1", repository, revision)
            git("checkout", "--quiet", "--force", "--detach", revision)
    (work / "harness.cpp").write_text(HARNESS)
    exe = work / "bc6h-oracle"
    source = work / "DirectXTex" / "DirectXTex"
    subprocess.run(["g++", "-std=c++17", "-O1", "-w", *(f"-I{work / i}" for i in INCLUDES),
                    "-o", str(exe), str(work / "harness.cpp"), str(source / "BC6HBC7.cpp"),
                    str(source / "BC.cpp")], check=True)
    return exe


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--work", required=True, type=pathlib.Path,
                    help="scratch directory outside the repository for the decoder's source")
    work = ap.parse_args().work.resolve()
    if work.is_relative_to(ROOT):
        raise SystemExit("--work must be outside the repository: no Microsoft source goes in it")
    exe = build(work)

    blocks = [block(mode, n) for mode in RED for n in range(BLOCKS)]
    out = subprocess.run([str(exe)], input="".join(f"{b.hex()}\n" for b in blocks), check=True,
                         stdout=subprocess.PIPE, text=True).stdout.splitlines()
    if len(out) != len(blocks):
        raise SystemExit(f"{len(out)} results for {len(blocks)} blocks")

    records = []
    for i, mode in enumerate(RED):
        part = slice(i * BLOCKS, (i + 1) * BLOCKS)
        records.append({
            "mode": mode,
            "endpointBits": len(RED[mode]),
            "data": base64.b64encode(b"".join(blocks[part])).decode(),
            "halves": base64.b64encode(bytes.fromhex("".join(out[part]))).decode(),
        })
    tex = "https://github.com/microsoft/DirectXTex"
    head = {
        "_oracle": (f"D3DXDecodeBC6HU, {tex} (MIT) at {SOURCES[tex]}, for generated unsigned "
                    "BC6H blocks only (plan section 5)"),
        "_generator": "scripts/make-bc6h-goldens.py",
        "_data": (f"{BLOCKS} blocks, base64: SHAKE-256 of 'bc6h mode <mode> <n>' with the mode bits "
                  "set; blocks 0 to 3 have the first endpoint's red at half the range - 1, half, "
                  "half + 1 and the maximum"),
        "_halves": ("the pixels' R, G and B as little-endian half floats, base64, the blocks as "
                    "a 4 pixels wide image, top row first"),
    }
    body = ",\n".join("    " + json.dumps(r) for r in records)
    GOLDEN.write_text(json.dumps(head, indent=2)[:-2] + ',\n  "modes": [\n' + body + "\n  ]\n}\n")
    print(f"wrote {GOLDEN.relative_to(ROOT)}: {len(records)} modes, {BLOCKS} blocks each")


if __name__ == "__main__":
    sys.exit(main())
