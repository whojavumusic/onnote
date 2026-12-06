"""Start OnNote: `python -m onnote`."""

from __future__ import annotations

import argparse
import socket
import sys
import threading
import webbrowser

from . import config


def main() -> int:
    parser = argparse.ArgumentParser(prog="onnote", description="Singing practice app")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    args = parser.parse_args()

    with socket.socket() as probe:
        if probe.connect_ex((config.HOST, config.PORT)) == 0:
            print(f"OnNote is already running at {config.origin()}")
            if not args.no_browser:
                webbrowser.open(config.origin())
            return 0

    import uvicorn

    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(config.origin())).start()
    print(f"OnNote is running at {config.origin()}  (Ctrl+C to stop)")
    print(f"Your songs and settings are in {config.home()}")
    uvicorn.run("onnote.server:app", host=config.HOST, port=config.PORT, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
