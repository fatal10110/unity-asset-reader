#!/usr/bin/env python3
"""Record Pillow's pixels of generated BC6H blocks of every mode (#490).

For the pixels of unsigned BC6H blocks, the reference is Pillow's "bcn" decoder,
the one UnityPy uses (plan section 5, revision 2026-12-23e): AssetStudio's
Texture2DDecoder turns an endpoint at half its range into the largest value.
This script writes `fixtures/bc6h-block-goldens.json`. Nothing here runs this
library (R12).

The blocks are not a texture anyone made: they are SHAKE-256 output, named by
the case, with the mode bits set, and in the first ones of each mode the first
endpoint's red value too. A rerun writes the same file.

  python scripts/make-bc6h-goldens.py      # needs Pillow 13.0.0
"""

import base64
import hashlib
import json
import pathlib

import PIL
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
GOLDEN = ROOT / "fixtures" / "bc6h-block-goldens.json"
PILLOW = "13.0.0"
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


def main():
    if PIL.__version__ != PILLOW:
        raise SystemExit(f"needs Pillow {PILLOW}, found {PIL.__version__}")
    records = []
    for mode in RED:
        data = b"".join(block(mode, n) for n in range(BLOCKS))
        # One column of blocks, so the pixels of a block are consecutive.
        pixels = Image.frombytes("RGB", (4, 4 * BLOCKS), data, "bcn", 6).tobytes()
        records.append({
            "mode": mode,
            "endpointBits": len(RED[mode]),
            "data": base64.b64encode(data).decode(),
            "pixels": base64.b64encode(pixels).decode(),
        })
    head = {
        "_oracle": f"Pillow {PILLOW} 'bcn' decoder, for unsigned BC6H blocks only (plan section 5)",
        "_generator": "scripts/make-bc6h-goldens.py",
        "_data": (f"{BLOCKS} blocks, base64: SHAKE-256 of 'bc6h mode <mode> <n>' with the mode bits "
                  "set; blocks 0 to 3 have the first endpoint's red at half the range - 1, half, "
                  "half + 1 and the maximum"),
        "_pixels": "RGB8, base64, the blocks as a 4 pixels wide image, top row first",
    }
    body = ",\n".join("    " + json.dumps(r) for r in records)
    GOLDEN.write_text(json.dumps(head, indent=2)[:-2] + ',\n  "modes": [\n' + body + "\n  ]\n}\n")
    print(f"wrote {GOLDEN.relative_to(ROOT)}: {len(records)} modes, {BLOCKS} blocks each")


if __name__ == "__main__":
    main()
