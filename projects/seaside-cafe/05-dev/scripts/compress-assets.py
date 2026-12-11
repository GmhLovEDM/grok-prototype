#!/usr/bin/env python3
"""把 assets/ 下游戏用到的 PNG 原图压成同名 WebP，放在原图旁边。原图保留不动。

背景：有损 WebP，质量 82。
立绘：有损 WebP，质量 88，保留透明通道。
跳过以下划线开头的目录（_generation、_reviews）。
已经比原图新的 WebP 不重复生成，加 --force 全部重做。

用法：python3 scripts/compress-assets.py [--force]
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "assets")
QUALITY = {"backgrounds": 82, "portraits": 88}


def convert(job):
    src, quality = job
    dst = src[:-4] + ".webp"
    im = Image.open(src)
    im = im.convert("RGBA") if "A" in im.getbands() else im.convert("RGB")
    im.save(dst, "WEBP", quality=quality, method=6)
    return os.path.getsize(src), os.path.getsize(dst)


def main():
    force = "--force" in sys.argv
    jobs = []
    for kind, quality in QUALITY.items():
        base = os.path.join(ROOT, kind)
        for folder, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs if not d.startswith("_")]
            if os.path.basename(folder).startswith("_"):
                continue
            for name in files:
                if not name.endswith(".png"):
                    continue
                src = os.path.join(folder, name)
                dst = src[:-4] + ".webp"
                if not force and os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
                    continue
                jobs.append((src, quality))
    before = after = 0
    with ProcessPoolExecutor() as pool:
        for b, a in pool.map(convert, jobs):
            before += b
            after += a
    print(f"压缩 {len(jobs)} 张：{before / 1e6:.1f}MB -> {after / 1e6:.1f}MB")


if __name__ == "__main__":
    main()
