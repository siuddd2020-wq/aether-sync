#!/usr/bin/env python3
"""
Stdlib-only bundler for Cloudflare Pages deployment.
Copies runtime files (web/, assets/cards/, assets/ar_sprites/, assets/tags/,
data/cards.json, tools/*.html, _headers, and root index.html) into dist_pages/
without modifying any source assets or pushing to Git.

Usage:
  python tools/build_pages.py
"""
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist_pages"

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


def main() -> None:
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
    for check in ("index.html", "web/index.html", "web/arena.html", "web/js/arena-sfx.js", "tools/print_cards.html", "data/cards.json", "_headers"):
        assert (DIST / check).exists(), f"Missing {check} in dist_pages!"
    print("Verified dist_pages/ contains index.html, web/arena.html, web/js/arena-sfx.js, web/index.html, tools/print_cards.html, data/cards.json, _headers, and all assets.")


if __name__ == "__main__":
    main()
