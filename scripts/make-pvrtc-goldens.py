#!/usr/bin/env python3
"""Record Imagination's own pixels of PVRTC textures below 2 x 2 blocks (#441).

For PVRTC textures below 2 x 2 blocks, and only those, the oracle is
Imagination's decoder (plan section 5, revision 2026-12-23b):
`PVRTDecompressPVRTC` of powervr-graphics/Native_SDK (MIT) at REVISION. This
script fetches its two source files into a scratch directory outside the
repository, compiles them with the harness below and writes
`fixtures/pvrtc-small-goldens.json`. None of that source is committed. Nothing
here runs this library (R12).

The compressed data is not a texture anyone made: it is SHAKE-256 output, named
by the case, so every modulation and colour mode occurs and a rerun writes the
same file. How many bytes of it a size takes is the decoder's own return value.

  python3 scripts/make-pvrtc-goldens.py --work <scratch dir outside the repository>
"""

import argparse
import base64
import hashlib
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
GOLDEN = ROOT / "fixtures" / "pvrtc-small-goldens.json"
REPOSITORY = "https://github.com/powervr-graphics/Native_SDK"
REVISION = "eadb2b7a7a5fc2432ead5ee64c6155e11764370c"
SOURCE_DIR = "framework/PVRCore/texture"
SOURCES = {
    "PVRTDecompress.cpp": "74559c5a4b8161aafce1ebe984bf8060896feaa81276b614491dbee755d6e4c7",
    "PVRTDecompress.h": "67123a36b99df380af76a65f3dfa3a7f368a153f5401b36a9ff1ed233cee6f5f",
}
# Bits per pixel -> the sizes, each below 2 x 2 blocks (16 x 8 at 2 bpp, 8 x 8 at
# 4 bpp) on at least one side; the longer ones are short on one side only.
SIZES = {
    2: [(1, 1), (2, 2), (4, 4), (8, 4), (8, 8), (16, 4), (4, 8), (5, 3), (32, 4), (8, 16)],
    4: [(1, 1), (2, 2), (4, 4), (8, 4), (4, 8), (2, 8), (5, 3), (16, 4), (4, 16)],
}
INPUTS = 3  # per size

HARNESS = r"""
// Written by scripts/make-pvrtc-goldens.py. Reads "<bpp> <width> <height> <hex data>"
// lines, writes "<bytes the decoder consumed> <hex RGBA>" lines.
#include "PVRTDecompress.h"
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

int main()
{
    unsigned bpp, width, height;
    std::string hex;
    while (std::cin >> bpp >> width >> height >> hex)
    {
        std::vector<uint8_t> data(hex.size() / 2);
        for (size_t i = 0; i < data.size(); i++)
            data[i] = static_cast<uint8_t>(std::stoul(hex.substr(2 * i, 2), nullptr, 16));
        std::vector<uint8_t> out(size_t(width) * height * 4), again(out.size());
        uint32_t used = pvr::PVRTDecompressPVRTC(data.data(), bpp == 2, width, height, out.data());
        if (used > data.size()) { std::fprintf(stderr, "input too short\n"); return 1; }
        // The bytes past `used` must not matter.
        std::vector<uint8_t> flipped(data);
        for (size_t i = used; i < flipped.size(); i++) flipped[i] ^= 0xff;
        pvr::PVRTDecompressPVRTC(flipped.data(), bpp == 2, width, height, again.data());
        if (again != out) { std::fprintf(stderr, "read past the size it returns\n"); return 1; }
        std::printf("%u ", used);
        for (uint8_t b : out) std::printf("%02x", b);
        std::printf("\n");
    }
    return 0;
}
"""


def build(work):
    """Fetch the decoder at REVISION into `work` and compile the harness; its path."""
    sdk = work / "Native_SDK"
    sdk.mkdir(parents=True, exist_ok=True)

    def git(*args):
        subprocess.run(["git", "-C", str(sdk), *args], check=True)

    git("init", "--quiet")
    # Only the commit and its trees; `git show` fetches the two files.
    git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", REPOSITORY, REVISION)
    for name, sha256 in SOURCES.items():
        data = subprocess.run(["git", "-C", str(sdk), "show", f"{REVISION}:{SOURCE_DIR}/{name}"],
                              check=True, capture_output=True).stdout
        if hashlib.sha256(data).hexdigest() != sha256:
            raise SystemExit(f"{name} at {REVISION} is not the pinned file")
        (work / name).write_bytes(data)
    (work / "harness.cpp").write_text(HARNESS)
    exe = work / "pvrtc-oracle"
    subprocess.run(["g++", "-std=c++14", "-O1", "-fno-strict-aliasing", "-o", str(exe),
                    str(work / "harness.cpp"), str(work / "PVRTDecompress.cpp")], check=True)
    return exe


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--work", required=True, type=pathlib.Path,
                    help="scratch directory outside the repository for the decoder's source")
    work = ap.parse_args().work.resolve()
    if work.is_relative_to(ROOT):
        raise SystemExit("--work must be outside the repository: no Imagination source goes in it")
    exe = build(work)

    cases = []
    for bpp, sizes in SIZES.items():
        for width, height in sizes:
            for n in range(INPUTS):
                name = f"pvrtc {bpp}bpp {width}x{height} {n}"
                # More than any size here takes; cut to what the decoder consumed below.
                cases.append((bpp, width, height, hashlib.shake_256(name.encode()).digest(256)))
    lines = "".join(f"{bpp} {w} {h} {data.hex()}\n" for bpp, w, h, data in cases)
    out = subprocess.run([str(exe)], input=lines, check=True, capture_output=True,
                         text=True).stdout.splitlines()
    if len(out) != len(cases):
        raise SystemExit(f"{len(out)} results for {len(cases)} inputs")

    records = []
    for (bpp, width, height, data), line in zip(cases, out):
        used, rgba = line.split()
        records.append({
            "bpp": bpp, "width": width, "height": height, "bytes": int(used),
            "data": base64.b64encode(data[:int(used)]).decode(),
            "pixels": base64.b64encode(bytes.fromhex(rgba)).decode(),
        })
    head = {
        "_oracle": (f"PVRTDecompressPVRTC, {REPOSITORY} (MIT) at {REVISION}, {SOURCE_DIR}, "
                    "for PVRTC below 2 x 2 blocks only (plan section 5)"),
        "_generator": "scripts/make-pvrtc-goldens.py",
        "_sources": SOURCES,
        "_data": ("SHAKE-256 of 'pvrtc <bpp>bpp <width>x<height> <n>', base64: the `bytes` bytes "
                  "the decoder says it consumed, which is the 2 x 2 block size or more"),
        "_pixels": "RGBA8, base64, rows as the decoder writes them (Unity's stored order)",
    }
    body = ",\n".join("    " + json.dumps(r) for r in records)
    GOLDEN.write_text(json.dumps(head, indent=2)[:-2] + ',\n  "cases": [\n' + body + "\n  ]\n}\n")
    print(f"wrote {GOLDEN.relative_to(ROOT)}: {len(records)} cases")


if __name__ == "__main__":
    sys.exit(main())
