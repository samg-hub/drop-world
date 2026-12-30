#!/usr/bin/env python3
"""Render Drop World frames through the Blood cdylib and save PNGs."""
import ctypes
import struct
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def write_png(path: Path, w: int, h: int, rgba: bytes) -> None:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + rgba[y * w * 4:(y + 1) * w * 4] for y in range(h))
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 6))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def main() -> int:
    lib = ctypes.CDLL(str(ROOT / "libdropworld-linux.so"))
    lib.blood_thread_enter.restype = ctypes.c_int32
    lib.drop_game_create.restype = ctypes.c_uint64
    lib.drop_game_touch.argtypes = [ctypes.c_uint64, ctypes.c_int32, ctypes.c_int32, ctypes.c_int32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32]
    lib.drop_game_render.argtypes = [ctypes.c_uint64, ctypes.POINTER(ctypes.c_uint32), ctypes.c_size_t, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32]
    lib.drop_game_render.restype = ctypes.c_uint32
    lib.drop_game_destroy.argtypes = [ctypes.c_uint64]
    lib.blood_last_trap_code.restype = ctypes.c_int32

    print("thread_enter", lib.blood_thread_enter())
    game = lib.drop_game_create()
    print("handle", game)

    # Preview frame: walk up-right for ~1s, keep touching.
    w, h = 540, 960
    buf = (ctypes.c_uint32 * (w * h))()
    # Joystick (left thumb) pushed up-right; camera untouched.
    lib.drop_game_touch(game, 0, 124, 806, 1, w, h)
    lib.drop_game_touch(game, 0, 170, 740, 2, w, h)
    for _ in range(60):
        ok = lib.drop_game_render(game, buf, w * h, w, h, w, 16)
        if not ok:
            print("trap", lib.blood_last_trap_code())
            return 1
    write_png(ROOT / "preview.png", w, h, ctypes.string_at(buf, w * h * 4))
    print("wrote preview.png")

    # App icon: fresh game, square frame, no touch UI.
    lib.drop_game_destroy(game)
    game = lib.drop_game_create()
    s = 512
    ibuf = (ctypes.c_uint32 * (s * s))()
    for _ in range(10):
        ok = lib.drop_game_render(game, ibuf, s * s, s, s, s, 16)
        if not ok:
            print("trap", lib.blood_last_trap_code())
            return 1
    icon_dir = ROOT / "android" / "res" / "mipmap-xxxhdpi"
    icon_dir.mkdir(parents=True, exist_ok=True)
    write_png(icon_dir / "ic_launcher.png", s, s, ctypes.string_at(ibuf, s * s * 4))
    print("wrote icon")
    lib.drop_game_destroy(game)
    lib.blood_thread_leave()
    return 0


if __name__ == "__main__":
    sys.exit(main())
