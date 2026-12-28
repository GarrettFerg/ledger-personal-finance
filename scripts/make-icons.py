#!/usr/bin/env python3
import struct
import zlib
from pathlib import Path

def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

def write_png(path, size):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            nx = (x + 0.5) / size
            ny = (y + 0.5) / size
            # rounded square
            inset = 0.08
            radius = 0.18
            inside = True
            cx = min(max(nx, inset + radius), 1 - inset - radius)
            cy = min(max(ny, inset + radius), 1 - inset - radius)
            if nx < inset or nx > 1 - inset or ny < inset or ny > 1 - inset:
                # check corner distance only when outside the inner rect
                dx = 0 if inset + radius <= nx <= 1 - inset - radius else (nx - cx)
                dy = 0 if inset + radius <= ny <= 1 - inset - radius else (ny - cy)
                if dx * dx + dy * dy > radius * radius and not (inset <= nx <= 1 - inset and inset <= ny <= 1 - inset):
                    inside = False
            if not inside:
                row.extend((0, 0, 0, 0))
                continue
            t = ny
            r = int(15 + (67 - 15) * t)
            g = int(118 + (56 - 118) * t)
            b = int(110 + (202 - 110) * t)
            # simple ledger mark
            mark = (0.30 < nx < 0.70 and 0.28 < ny < 0.36) or (0.30 < nx < 0.62 and 0.46 < ny < 0.54) or (0.30 < nx < 0.54 and 0.64 < ny < 0.72)
            if mark:
                row.extend((255, 255, 255, 255))
            else:
                row.extend((r, g, b, 255))
        rows.append(bytes(row))
    raw = b"".join(rows)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    Path(path).write_bytes(png)

out = Path(__file__).resolve().parents[1] / "client" / "public"
write_png(out / "icon-192.png", 192)
write_png(out / "icon-512.png", 512)
print("wrote icons")
