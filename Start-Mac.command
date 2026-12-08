#!/bin/bash
# Double-click this file to start the Biochem II Review site.
# (The first time, macOS may block it: right-click it, choose Open, then Open again.)
cd "$(dirname "$0")" || exit 1
echo
echo "=========================================="
echo "  Biochem II Review - starting up..."
echo "=========================================="
echo

if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)' >/dev/null 2>&1; then
  python3 server.py && exit 0
  echo "The server stopped with an error."
else
  echo "Python 3 is not ready on this Mac yet."
  echo
  echo "If a window popped up asking to install \"command line developer tools\","
  echo "click Install, wait for it to finish, then double-click Start-Mac.command again"
  echo "for FULL MODE (progress saved in this folder)."
fi
echo
echo "Opening the site in SIMPLE MODE (progress is saved in your web browser)..."
open "docs/index.html"
echo
read -r -p "Press Enter to close this window."
