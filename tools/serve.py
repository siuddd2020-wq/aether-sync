#!/usr/bin/env python3
"""
Lightweight local HTTP server for Aether Sync (裂界共鳴) WebAR, print, and review tools.
Serves the project root so /web/, /assets/, /data/, and /tools/ all work cleanly
with proper MIME types for .wasm (application/wasm) and ES modules.

Usage:
  python tools/serve.py [port]
"""
import http.server
import mimetypes
import os
import socketserver
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000

# Explicit MIME types required for ES modules, Web Workers, and WASM
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/webp", ".webp")


class AetherSyncHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".webp": "image/webp",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()


def main() -> None:
    os.chdir(ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", PORT), AetherSyncHandler) as httpd:
        print(f"Serving Aether Sync at http://127.0.0.1:{PORT}/")
        print(f"  - Battle Arena:  http://127.0.0.1:{PORT}/web/arena.html")
        print(f"  - WebAR App:     http://127.0.0.1:{PORT}/web/")
        print(f"  - Art Review:    http://127.0.0.1:{PORT}/tools/art_review.html")
        print(f"  - Print Cards:   http://127.0.0.1:{PORT}/tools/print_cards.html")
        print(f"  - Print Playmat: http://127.0.0.1:{PORT}/tools/print_playmat.html")
        print("Press Ctrl+C to stop.")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")


if __name__ == "__main__":
    main()
