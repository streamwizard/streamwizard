"""SWIRL-174: clears bitstream_restriction_flag in every H.264 SPS of an Annex B file
(drops its fields), so a decoder must guess the reorder depth. For a
decoder test fixture (SWIRL-174). Usage: strip-vui-reorder.py in.h264 out.h264"""
import sys


def unescape(b):
    out, zeros = bytearray(), 0
    for x in b:
        if zeros >= 2 and x == 3:
            zeros = 0
            continue
        out.append(x)
        zeros = zeros + 1 if x == 0 else 0
    return bytes(out)


def escape(b):
    out, zeros = bytearray(), 0
    for x in b:
        if zeros >= 2 and x <= 3:
            out.append(3)
            zeros = 0
        out.append(x)
        zeros = zeros + 1 if x == 0 else 0
    return bytes(out)


class R:
    def __init__(self, b):
        self.b, self.p = b, 0

    def u(self, n):
        v = 0
        for _ in range(n):
            v = (v << 1) | ((self.b[self.p >> 3] >> (7 - (self.p & 7))) & 1)
            self.p += 1
        return v

    def ue(self):
        z = 0
        while self.u(1) == 0:
            z += 1
        return (1 << z) - 1 + self.u(z)

    def se(self):
        k = self.ue()
        return (k + 1) // 2 if k & 1 else -(k // 2)


def hrd(r):
    cnt = r.ue() + 1
    r.u(4), r.u(4)
    for _ in range(cnt):
        r.ue(), r.ue(), r.u(1)
    r.u(5), r.u(5), r.u(5), r.u(5)


def strip(rbsp):
    """Returns the SPS RBSP with bitstream_restriction_flag cleared."""
    r = R(rbsp)
    r.u(8)  # NAL header
    profile = r.u(8)
    r.u(8), r.u(8)
    r.ue()
    if profile in (100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135):
        cf = r.ue()
        if cf == 3:
            r.u(1)
        r.ue(), r.ue(), r.u(1)
        if r.u(1):
            raise SystemExit("scaling matrices not handled")
    r.ue()
    poc = r.ue()
    if poc == 0:
        r.ue()
    elif poc == 1:
        r.u(1), r.se(), r.se()
        for _ in range(r.ue()):
            r.se()
    r.ue(), r.u(1), r.ue(), r.ue()
    if not r.u(1):
        r.u(1)
    r.u(1)
    if r.u(1):
        r.ue(), r.ue(), r.ue(), r.ue()
    if not r.u(1):
        raise SystemExit("no VUI")
    if r.u(1):
        if r.u(8) == 255:
            r.u(16), r.u(16)
    if r.u(1):
        r.u(1)
    if r.u(1):
        r.u(3), r.u(1)
        if r.u(1):
            r.u(8), r.u(8), r.u(8)
    if r.u(1):
        r.ue(), r.ue()
    if r.u(1):
        r.u(32), r.u(32), r.u(1)
    nal = r.u(1)
    if nal:
        hrd(r)
    vcl = r.u(1)
    if vcl:
        hrd(r)
    if nal or vcl:
        r.u(1)
    r.u(1)  # pic_struct_present
    pos = r.p
    if not r.u(1):
        raise SystemExit("no bitstream_restriction")
    bits = [(rbsp[i >> 3] >> (7 - (i & 7))) & 1 for i in range(pos)]
    bits += [0, 1]  # flag 0, rbsp_stop_one_bit
    while len(bits) % 8:
        bits.append(0)
    return bytes(int("".join(map(str, bits[i:i + 8])), 2) for i in range(0, len(bits), 8))


data = open(sys.argv[1], "rb").read()
starts = []
i = 0
while True:
    i = data.find(b"\x00\x00\x01", i)
    if i < 0:
        break
    starts.append(i + 3)
    i += 3
out = bytearray(data[:starts[0]])
n = 0
for k, s in enumerate(starts):
    end = starts[k + 1] - 3 if k + 1 < len(starts) else len(data)
    unit = data[s:end]
    # A 4-byte start code's leading zero belongs to the next one.
    trail = b""
    if k + 1 < len(starts) and unit.endswith(b"\x00"):
        unit, trail = unit[:-1], b"\x00"
    if unit and unit[0] & 0x1F == 7:
        unit = escape(strip(unescape(unit)))
        n += 1
    out += unit + trail + (b"\x00\x00\x01" if k + 1 < len(starts) else b"")
open(sys.argv[2], "wb").write(out)
print(f"{n} SPS rewritten")
