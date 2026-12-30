#!/usr/bin/env python3
"""
Lightweight local HTTP server for Aether Sync (裂界共鳴) print & review tools.
Serves the project root so fetch('../data/cards.json') and SVG/PNG assets work
cleanly without browser file:// CORS issues.

Usage:
  python tools/serve.py [port]
"""
import http.server
import os
import socketserver
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        super().end_headers()


def main() -> None:
    os.chdir(ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", PORT), NoCacheHandler) as httpd:
        print(f"Serving Aether Sync at http://127.0.0.1:{PORT}/")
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
