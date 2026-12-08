#!/bin/bash
# Start the Biochem II Review site:  ./start-linux.sh   (or: bash start-linux.sh)
cd "$(dirname "$0")" || exit 1
if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)' >/dev/null 2>&1; then
  exec python3 server.py "$@"
fi
echo "Python 3.7+ was not found. Install it with your package manager, for example:"
echo "  sudo apt install python3      (Debian/Ubuntu)"
echo "  sudo dnf install python3      (Fedora/RHEL)"
echo
echo "Opening the site in SIMPLE MODE (progress is saved in your web browser)..."
xdg-open "docs/index.html" >/dev/null 2>&1 || echo "Open docs/index.html in your browser."
