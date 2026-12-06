#!/usr/bin/env python3
"""Draw the VICTORA application icon and write it as victora.ico and victora-256.png.

    python -I launcher/victora/tools/make_icon.py            # writes into launcher/victora/web/img
    python -I launcher/victora/tools/make_icon.py --out DIR  # writes into DIR instead
    python -I launcher/victora/tools/make_icon.py --check    # exit 1 when the files there are not what it would write

The picture is the one web/img/icon.svg describes: the emblem of web/img/logo.svg (a V of two ribbons whose tips
are folded back along the centre line) on a rounded dark tile with a glow inside. Nothing is converted from the SVG
files and no image library is used. The shapes are the polygons listed below, filled by a small scanline rasterizer
(SUB sub-scanlines a pixel row, exact coverage along the row) with linear and radial gradients.

The output is a function of this file alone: no clock, no random numbers, only + - * / and square roots on doubles
(no trigonometry, whose last bit differs between C libraries), and the PNG data is packed by the DEFLATE writer below
instead of zlib.compress, whose bytes differ between zlib and zlib-ng (the Windows build of Python 3.14 has the
latter). So two runs, two machines and two Python versions give the same bytes, and tests/test_victora_art.py holds
the files in the repository to that.

Sizes: 16, 24, 32, 48, 64, 128 and 256 px, each a PNG-compressed entry of the ICO; victora-256.png is the largest
on its own. Below 256 px the emblem is drawn larger on the tile, as small icons are, and at every size its top edge
and its corners are put on pixel boundaries. Standard library only.
"""
import argparse
import math
import os
import struct
import sys
import zlib          # crc32 and adler32 only: checksums, the same everywhere

HERE = os.path.dirname(os.path.abspath(__file__))
IMG = os.path.join(os.path.dirname(HERE), "web", "img")

SIZES = (16, 24, 32, 48, 64, 128, 256)
GRID = 256      # the design grid of icon.svg and logo.svg
SUB = 16        # sub-scanlines per pixel row

PINK, VIOLET, BLUE = "#ff3d9a", "#a855f7", "#5b5bff"      # the brand gradient

# The emblem on the grid of logo.svg; every edge but the top ones and the centre line has the slope 5:9.
#   A----B       C----D      A-B-N-T  the left ribbon          F-N-T  its tip, folded back onto it
#    \    \     /    /       D-C-N-T  the right ribbon         E-N-T  the right ribbon's tip
#     \    \   /    /        N-F and N-E are the free edges of the two flaps; they shade the ribbon under them.
#      \    \ /    /
#       \    N    /
#        F   |   E
#         \  |  /
#          \ | /
#            T
EMBLEM = {
    "A": (8, 20), "B": (78, 20), "N": (128, 110), "F": (93, 173),
    "T": (128, 236), "E": (163, 173), "C": (178, 20), "D": (248, 20),
}
EMBLEM_WIDTH = EMBLEM["D"][0] - EMBLEM["A"][0]      # 240
EMBLEM_HEIGHT = EMBLEM["T"][1] - EMBLEM["A"][1]     # 216

TILE_RADIUS = 58        # of the 256 grid
TILE_CENTRE_Y = 133.5   # where the middle of the emblem's box sits: a little low, a V is heavy at the top
# How wide the emblem is drawn, in pixels, at each size (icon.svg has the 256 px one: 150 px, scale 0.625).
EMBLEM_PIXELS = {16: 12, 24: 18, 32: 22, 48: 32, 64: 42, 128: 80, 256: 150}


def colour(text, alpha=1.0):
    """'#rrggbb' as (r, g, b, alpha), r, g and b in 0..255."""
    return (int(text[1:3], 16), int(text[3:5], 16), int(text[5:7], 16), alpha)


def linear(start, end, stops):
    """A linear gradient from `start` to `end`; `stops` are (offset, (r, g, b, alpha)) in rising order."""
    return ("linear", start, end, tuple(stops))


def radial(centre, radius, stops):
    return ("radial", centre, radius, tuple(stops))


def rounded_rect(x0, y0, x1, y1, r, steps=32):
    """A rounded rectangle as a polygon, clockwise from the top edge. The quarter circles come from the rational
    parametrisation ((1 - t*t) / (1 + t*t), 2t / (1 + t*t)), 0 <= t <= 1, so no sine or cosine is called."""
    arc = []
    for i in range(steps + 1):
        t = i / steps
        d = 1 + t * t
        arc.append(((1 - t * t) / d, 2 * t / d))      # (cos, sin) from 0 to 90 degrees
    points = []
    points += [(x1 - r + r * s, y0 + r - r * c) for c, s in arc]      # top right
    points += [(x1 - r + r * c, y1 - r + r * s) for c, s in arc]      # bottom right
    points += [(x0 + r - r * s, y1 - r + r * c) for c, s in arc]      # bottom left
    points += [(x0 + r - r * c, y0 + r - r * s) for c, s in arc]      # top left
    return points


def emblem_layers():
    """The emblem as (contours, paint) from the bottom layer up, on the grid of logo.svg."""
    a, b, n, f, t, e, c, d = (EMBLEM[k] for k in "ABNFTECD")
    shadow = [(0, colour("#1e083c", 0.4)), (1, colour("#1e083c", 0.0))]
    return [
        # The whole silhouette first, so that no background shows through where two ribbons meet.
        ([[a, b, n, c, d, t]], linear((8, 0), (248, 0), [(0, colour(PINK)), (0.5, colour(VIOLET)), (1, colour(BLUE))])),
        ([[a, b, n, t]], linear((43, 20), (110.5, 141.5), [(0, colour(PINK)), (1, colour("#d848c4"))])),
        ([[d, c, n, t]], linear((213, 20), (145.5, 141.5), [(0, colour(BLUE)), (1, colour("#7e58fb"))])),
        # What the flaps shade: 30 units up each ribbon from the flap's free edge.
        ([[n, f, (78, 146), (113, 83)]], linear((128, 110), (105.1, 97.3), shadow)),
        ([[n, e, (178, 146), (143, 83)]], linear((128, 110), (150.9, 97.3), shadow)),
        ([[f, n, t]], linear((128, 110), (181.5, 139.7), [(0, colour("#cf58ea")), (1, colour(VIOLET))])),
        ([[e, n, t]], linear((128, 110), (74.5, 139.7), [(0, colour("#8566fd")), (1, colour("#9558f8"))])),
    ]


def tile_layers(edge):
    """The tile of icon.svg on the 256 grid; `edge` is the width of its light rim."""
    tile = rounded_rect(0, 0, GRID, GRID, TILE_RADIUS)
    inner = rounded_rect(edge, edge, GRID - edge, GRID - edge, TILE_RADIUS - edge)
    white = "#ffffff"
    return [
        ([tile], linear((0, 0), (0, GRID), [(0, colour("#261650")), (0.55, colour("#140c2e")), (1, colour("#0a0718"))])),
        ([tile], radial((128, 292), 190, [(0, colour(PINK, 0.34)), (1, colour(PINK, 0.0))])),
        ([tile], radial((128, 134), 122, [(0, colour(VIOLET, 0.34)), (1, colour(VIOLET, 0.0))])),
        ([tile, inner], linear((0, 0), (0, GRID),
                               [(0, colour(white, 0.26)), (0.5, colour(white, 0.06)), (1, colour(white, 0.1))])),
    ]


def place(layers, scale, dx=0.0, dy=0.0):
    """The layers scaled by `scale` and then moved by (dx, dy), gradients with them."""
    def at(p):
        return (p[0] * scale + dx, p[1] * scale + dy)

    placed = []
    for contours, paint in layers:
        if paint[0] == "linear":
            paint = ("linear", at(paint[1]), at(paint[2]), paint[3])
        else:
            paint = ("radial", at(paint[1]), paint[2] * scale, paint[3])
        placed.append(([[at(p) for p in points] for points in contours], paint))
    return placed


def emblem_placement(size):
    """(scale, dx, dy) that put the emblem on the 256 grid of the tile for an icon of `size` pixels: as wide as
    EMBLEM_PIXELS says, centred, its top edge on the pixel boundary nearest to where TILE_CENTRE_Y puts it."""
    pixel = GRID / size                                       # grid units in a pixel
    scale = EMBLEM_PIXELS[size] * pixel / EMBLEM_WIDTH
    top = TILE_CENTRE_Y - EMBLEM_HEIGHT * scale / 2           # of the emblem's box, on the grid
    top = math.floor(top / pixel + 0.5) * pixel
    return scale, GRID / 2 - 128 * scale, top - EMBLEM["A"][1] * scale


def icon_layers(size):
    """Everything an icon of `size` pixels is made of, in pixel coordinates."""
    pixel = GRID / size
    scale, dx, dy = emblem_placement(size)
    layers = tile_layers(max(2.0, 0.6 * pixel)) + place(emblem_layers(), scale, dx, dy)
    return place(layers, 1 / pixel)


# ---- the rasterizer --------------------------------------------------------------------------------------------

def coverage(contours, size):
    """How much of each pixel the contours cover (even-odd), as one list of `size` fractions per pixel row, or None
    for a row they do not touch. Each row is cut into SUB scanlines; along a scanline the covered length of every
    pixel is exact, kept as a partial amount at the two ends of a span and a running level between them."""
    edges = []
    for points in contours:
        for i, (x0, y0) in enumerate(points):
            x1, y1 = points[(i + 1) % len(points)]
            if y0 == y1:
                continue
            if y0 > y1:
                x0, y0, x1, y1 = x1, y1, x0, y0
            edges.append((y0, y1, x0, (x1 - x0) / (y1 - y0)))
    rows = []
    for row in range(size):
        live = [edge for edge in edges if edge[0] < row + 1 and edge[1] > row]
        if not live:
            rows.append(None)
            continue
        ends = [0.0] * (size + 1)
        steps = [0.0] * (size + 2)
        for sub in range(SUB):
            y = row + (sub + 0.5) / SUB
            crossings = sorted(x0 + (y - y0) * slope for y0, y1, x0, slope in live if y0 <= y < y1)
            for left, right in zip(crossings[0::2], crossings[1::2]):
                left, right = max(left, 0.0), min(right, float(size))
                if right <= left:
                    continue
                first, last = int(left), int(right)
                if first == last:
                    ends[first] += right - left
                else:
                    ends[first] += first + 1 - left
                    ends[last] += right - last
                    steps[first + 1] += 1.0
                    steps[last] -= 1.0
        line, level = [], 0.0
        for x in range(size):
            level += steps[x]
            line.append(min(1.0, (ends[x] + level) / SUB))
        rows.append(line)
    return rows


def shader(paint):
    """paint -> a function of a point that gives (r, g, b, alpha) there: colours are interpolated between the
    stops as they are (not premultiplied), which is what an SVG gradient does."""
    stops = paint[-1]
    if paint[0] == "linear":
        (x0, y0), (x1, y1) = paint[1], paint[2]
        dx, dy = x1 - x0, y1 - y0
        length2 = dx * dx + dy * dy

        def where(x, y):
            return ((x - x0) * dx + (y - y0) * dy) / length2
    else:
        (cx, cy), radius = paint[1], paint[2]

        def where(x, y):
            return math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / radius

    def at(x, y):
        t = where(x, y)
        if t <= stops[0][0]:
            return stops[0][1]
        for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
            if t <= t1:
                k = (t - t0) / (t1 - t0)
                return (c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k,
                        c0[2] + (c1[2] - c0[2]) * k, c0[3] + (c1[3] - c0[3]) * k)
        return stops[-1][1]

    return at


def render(size):
    """The icon of `size` pixels as RGBA bytes (not premultiplied), top row first."""
    canvas = [0.0] * (size * size * 4)        # premultiplied, r g b in 0..255, alpha in 0..1
    masks = {}
    for contours, paint in icon_layers(size):
        key = repr(contours)
        if key not in masks:                  # the tile is filled three times
            masks[key] = coverage(contours, size)
        at = shader(paint)
        for row, line in enumerate(masks[key]):
            if line is None:
                continue
            for x, cover in enumerate(line):
                if cover <= 0.0:
                    continue
                r, g, b, alpha = at(x + 0.5, row + 0.5)
                alpha *= cover
                if alpha <= 0.0:
                    continue
                i = (row * size + x) * 4
                rest = 1.0 - alpha
                canvas[i] = r * alpha + canvas[i] * rest
                canvas[i + 1] = g * alpha + canvas[i + 1] * rest
                canvas[i + 2] = b * alpha + canvas[i + 2] * rest
                canvas[i + 3] = alpha + canvas[i + 3] * rest
    out = bytearray(size * size * 4)
    for i in range(0, len(canvas), 4):
        alpha = canvas[i + 3]
        if alpha <= 0.0:
            continue
        out[i] = min(255, int(canvas[i] / alpha + 0.5))
        out[i + 1] = min(255, int(canvas[i + 1] / alpha + 0.5))
        out[i + 2] = min(255, int(canvas[i + 2] / alpha + 0.5))
        out[i + 3] = min(255, int(alpha * 255 + 0.5))
    return bytes(out)


# ---- DEFLATE, PNG and ICO --------------------------------------------------------------------------------------

LENGTH_BASE = (3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163,
               195, 227, 258)
LENGTH_EXTRA = (0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0)
DISTANCE_BASE = (1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
                 3073, 4097, 6145, 8193, 12289, 16385, 24577)
DISTANCE_EXTRA = (0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13)
WINDOW = 32768
LONGEST = 258
CANDIDATES = 16      # earlier places tried for one match


def _reversed(code, bits):
    out = 0
    for _ in range(bits):
        out = (out << 1) | (code & 1)
        code >>= 1
    return out


def _fixed_codes():
    """The fixed Huffman codes of RFC 1951, 3.2.6, as (bits to write, how many), already in writing order."""
    literal = []
    for symbol in range(288):
        if symbol < 144:
            code, bits = 0x30 + symbol, 8
        elif symbol < 256:
            code, bits = 0x190 + symbol - 144, 9
        elif symbol < 280:
            code, bits = symbol - 256, 7
        else:
            code, bits = 0xC0 + symbol - 280, 8
        literal.append((_reversed(code, bits), bits))
    return literal, [(_reversed(code, 5), 5) for code in range(30)]


def _slot(bases, value):
    """The last index whose base is not above `value`."""
    index = len(bases) - 1
    while bases[index] > value:
        index -= 1
    return index


def zlib_stream(data):
    """`data` as a zlib stream: one DEFLATE block with the fixed codes, matches found greedily through a table of
    the last places each three bytes were seen. zlib.decompress reads it back; unlike zlib.compress, it is the
    same bytes whatever library Python was built with."""
    literal, distance = _fixed_codes()
    out = bytearray(b"\x78\x01")
    bits, count = 3, 3                       # the last block (1), fixed codes (01)

    last = {}                                # three bytes -> where they were last seen
    before = [-1] * len(data)                # that place -> the one before it with the same three bytes
    size = len(data)
    i = 0
    while i < size:
        best, best_from = 0, 0
        if i + 3 <= size:
            key = data[i:i + 3]
            limit = min(LONGEST, size - i)
            j = last.get(key, -1)
            tried = 0
            while j >= 0 and i - j <= WINDOW and tried < CANDIDATES:
                length = 3
                while length + 8 <= limit and data[j + length:j + length + 8] == data[i + length:i + length + 8]:
                    length += 8
                while length < limit and data[j + length] == data[i + length]:
                    length += 1
                if length > best:
                    best, best_from = length, j
                    if length == limit:
                        break
                j = before[j]
                tried += 1
            before[i] = last.get(key, -1)
            last[key] = i
        if best >= 3:
            slot = _slot(LENGTH_BASE, best)
            code, width = literal[257 + slot]
            bits |= code << count
            count += width
            bits |= (best - LENGTH_BASE[slot]) << count
            count += LENGTH_EXTRA[slot]
            far = i - best_from
            slot = _slot(DISTANCE_BASE, far)
            code, width = distance[slot]
            bits |= code << count
            count += width
            bits |= (far - DISTANCE_BASE[slot]) << count
            count += DISTANCE_EXTRA[slot]
            for k in range(i + 1, min(i + best, size - 2)):
                key = data[k:k + 3]
                before[k] = last.get(key, -1)
                last[key] = k
            i += best
        else:
            code, width = literal[data[i]]
            bits |= code << count
            count += width
            i += 1
        while count >= 8:
            out.append(bits & 0xFF)
            bits >>= 8
            count -= 8
    code, width = literal[256]               # end of block
    bits |= code << count
    count += width
    while count > 0:
        out.append(bits & 0xFF)
        bits >>= 8
        count -= 8
    return bytes(out) + struct.pack(">I", zlib.adler32(data))


def png(size, rgba):
    """A square RGBA picture as a PNG file: 8 bits a channel, every row filtered by the row above it."""
    stride = size * 4
    raw = bytearray()
    above = bytes(stride)
    for y in range(size):
        line = rgba[y * stride:(y + 1) * stride]
        raw.append(2)
        raw += bytes((value - over) & 0xFF for value, over in zip(line, above))
        above = line

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib_stream(bytes(raw))) + chunk(b"IEND", b""))


def ico(pictures):
    """[(size, PNG bytes)] as an ICO file whose entries are those PNG files (a size of 256 is written as 0)."""
    offset = 6 + 16 * len(pictures)
    entries, bodies = b"", b""
    for size, data in pictures:
        entries += struct.pack("<BBBBHHII", size & 0xFF, size & 0xFF, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
        bodies += data
    return struct.pack("<HHH", 0, 1, len(pictures)) + entries + bodies


def build():
    """{file name: bytes} of everything this script writes."""
    pictures = [(size, png(size, render(size))) for size in SIZES]
    return {"victora.ico": ico(pictures), "victora-256.png": pictures[-1][1]}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Draw the VICTORA icon as victora.ico and victora-256.png.")
    parser.add_argument("--out", default=IMG, help="the folder to write into (default: ../web/img)")
    parser.add_argument("--check", action="store_true",
                        help="write nothing; exit 1 when the files in the folder are not what would be written")
    args = parser.parse_args(argv)
    files = build()
    if args.check:
        stale = []
        for name, data in files.items():
            try:
                with open(os.path.join(args.out, name), "rb") as f:
                    if f.read() != data:
                        stale.append(name)
            except OSError:
                stale.append(name)
        for name in stale:
            print(f"{name}: not what make_icon.py draws; run it again", file=sys.stderr)
        return 1 if stale else 0
    os.makedirs(args.out, exist_ok=True)
    for name, data in files.items():
        with open(os.path.join(args.out, name), "wb") as f:
            f.write(data)
        print(f"{os.path.join(args.out, name)}: {len(data)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
