#!/usr/bin/env python3
"""
Bundler for Cloudflare Pages / Workers Static Assets deployment.
1. Generates lightweight WebP thumbnails (max 480px wide, quality 82) into
   `web/thumbs/cards/` and `web/thumbs/sprites/` for fast Battle Arena loading
   WITHOUT modifying any original high-res PNGs in `assets/`.
2. Copies runtime files (web/, assets/cards/, assets/ar_sprites/, assets/tags/,
   data/cards.json, tools/*.html, _headers, and root index.html) into dist_pages/.

Usage:
  python tools/build_pages.py
"""
import shutil
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    Image = None

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist_pages"

THUMB_MAX_W = 480
THUMB_QUALITY = 82

COPY_DIRS = [
    "web",
    "assets/cards",
    "assets/ar_sprites",
    "assets/tags",
]

COPY_FILES = [
    "data/cards.json",
    "_headers",
    "index.html",
    "tools/print_cards.html",
    "tools/print_playmat.html",
    "tools/art_review.html",
]


def generate_webp_thumbs() -> tuple[int, int, int]:
    """Generate max-480px WebP thumbnails in web/thumbs/ leaving assets/ untouched."""
    if Image is None:
        print("Warning: Pillow not installed; skipping WebP thumbnail generation.")
        return 0, 0, 0

    pairs = [
        (ROOT / "assets" / "cards", ROOT / "web" / "thumbs" / "cards", "RGB"),
        (ROOT / "assets" / "ar_sprites", ROOT / "web" / "thumbs" / "sprites", "RGBA"),
    ]

    count = 0
    orig_bytes = 0
    thumb_bytes = 0

    for src_dir, dst_dir, mode in pairs:
        if not src_dir.exists():
            continue
        dst_dir.mkdir(parents=True, exist_ok=True)
        for src_path in sorted(src_dir.glob("*.png")):
            orig_bytes += src_path.stat().st_size
            dst_path = dst_dir / f"{src_path.stem}.webp"
            needs_build = (
                not dst_path.exists()
                or dst_path.stat().st_mtime < src_path.stat().st_mtime
            )
            if needs_build:
                with Image.open(src_path) as im:
                    im = im.convert(mode)
                    w, h = im.size
                    if w > THUMB_MAX_W:
                        new_h = max(1, round(h * (THUMB_MAX_W / w)))
                        im = im.resize((THUMB_MAX_W, new_h), Image.Resampling.LANCZOS)
                    im.save(dst_path, format="WEBP", quality=THUMB_QUALITY, method=4)
            thumb_bytes += dst_path.stat().st_size
            count += 1

    return count, orig_bytes, thumb_bytes


def main() -> None:
    thumb_count, orig_b, thumb_b = generate_webp_thumbs()
    if thumb_count:
        print(
            f"WebP thumbs ready in web/thumbs/: {thumb_count} files "
            f"({thumb_b / (1024 * 1024):.2f} MB vs {orig_b / (1024 * 1024):.2f} MB original PNGs)."
        )

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True, exist_ok=True)

    total_files = 0
    total_bytes = 0

    for rel_dir in COPY_DIRS:
        src = ROOT / rel_dir
        dst = DIST / rel_dir
        if not src.exists():
            raise FileNotFoundError(f"Required directory missing: {src}")
        shutil.copytree(src, dst)
        for f in dst.rglob("*"):
            if f.is_file():
                total_files += 1
                total_bytes += f.stat().st_size

    for rel_file in COPY_FILES:
        src = ROOT / rel_file
        if not src.exists():
            continue
        dst = DIST / rel_file
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        total_files += 1
        total_bytes += dst.stat().st_size

    mb = total_bytes / (1024 * 1024)
    print(f"Built {DIST.relative_to(ROOT)}/ successfully: {total_files} files ({mb:.2f} MB).")
    checks = (
        "index.html",
        "web/index.html",
        "web/arena.html",
        "web/js/arena-sfx.js",
        "web/thumbs/cards/card_100.webp",
        "web/thumbs/sprites/sprite_101.webp",
        "tools/print_cards.html",
        "data/cards.json",
        "_headers",
    )
    for check in checks:
        assert (DIST / check).exists(), f"Missing {check} in dist_pages!"
    print("Verified dist_pages/ contains all web apps, arena-sfx.js, WebP thumbnails, print tools, data/cards.json, _headers, and original assets.")


if __name__ == "__main__":
    main()
