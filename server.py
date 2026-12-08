#!/usr/bin/env python3
"""Biochem II review site -- local server.

Serves the website in docs/ and saves your study progress to
progress/progress.json next to this file, so it survives closing the browser,
clearing browser data, or switching browsers on this computer.

Only the Python standard library is used; nothing needs to be installed.

    python3 server.py               # start and open the browser
    python3 server.py --no-browser  # start without opening a browser
    python3 server.py --port 8123   # pick a specific port
"""
import sys

if sys.version_info < (3, 7):
    sys.exit("Python 3.7 or newer is needed. Get it from https://www.python.org/downloads/")

import argparse
import json
import os
import socket
import tempfile
import threading
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "docs"
DATA_DIR = ROOT / "progress"
DATA_FILE = DATA_DIR / "progress.json"
MAX_BODY = 20 * 1024 * 1024
_lock = threading.Lock()


def read_progress():
    try:
        return DATA_FILE.read_bytes()
    except FileNotFoundError:
        return b"null"


def write_progress(raw):
    DATA_DIR.mkdir(exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=DATA_DIR, prefix=".progress-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        if DATA_FILE.exists():
            # keep one backup of the previous save, just in case
            try:
                os.replace(DATA_FILE, DATA_DIR / "progress.backup.json")
            except OSError:
                pass
        os.replace(tmp, DATA_FILE)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def end_headers(self):
        # always serve fresh files so students never see a stale version
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if os.environ.get("REVIEW_VERBOSE"):
            super().log_message(fmt, *args)

    def _json(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/progress":
            with _lock:
                body = read_progress()
            return self._json(HTTPStatus.OK, body)
        return super().do_GET()

    def do_PUT(self):
        if self.path.split("?")[0] != "/api/progress":
            return self._json(HTTPStatus.NOT_FOUND, b'{"error":"not found"}')
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._json(HTTPStatus.BAD_REQUEST, b'{"error":"bad size"}')
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError("expected an object")
        except ValueError as e:
            return self._json(HTTPStatus.BAD_REQUEST, json.dumps({"error": str(e)}).encode())
        with _lock:
            write_progress(raw)
        return self._json(HTTPStatus.OK, b'{"ok":true}')

    do_POST = do_PUT


def free_port(start):
    for port in range(start, start + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise SystemExit("Could not find a free port between %d and %d" % (start, start + 49))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    if not (SITE / "index.html").exists():
        raise SystemExit("Can't find docs/index.html -- run this from the biochem2-review folder.")

    port = free_port(args.port)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = "http://localhost:%d/" % port
    line = "=" * 60
    print(line)
    print("  Biochem II Review is running at:  " + url)
    print("  Your progress is saved in:  " + str(DATA_FILE))
    print()
    print("  Leave this window open while you study.")
    print("  To stop: close this window (or press Ctrl+C).")
    print(line)
    sys.stdout.flush()
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped. Your progress is saved.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
