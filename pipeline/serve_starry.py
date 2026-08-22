"""Local service: click anywhere on the map, get that street's real night sky.

  python serve_starry.py [--port 8787]
  GET /starry?lat=43.6545&lng=-79.3832   -> JSON summary + image URLs
  GET /detect?pano=/data/...&/pano.jpg   -> fixture boxes from our detector
  GET /health                            -> {"ok": true}

WHY A SEPARATE SERVER AND NOT A NEXT.JS ROUTE. next.config.ts sets
`output: "export"`, so the site builds to static files with no server side.
Adding a route handler would break `npm run build` and the deployment with it.
This keeps that property: the site stays static, and this process is an optional
local extra. If it is not running the map simply does not offer the feature.

It writes into web/public/data/<city>/live/<hash>/, which the site already
serves as static files, so the browser fetches the images the ordinary way.

Results are cached by rounded location, because each miss costs Street View
requests and a Gemini generation. Identical clicks are free; a click 10 m away
is not.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from common import DATA_DIR, PIPELINE_DIR

# One generation at a time. The work is API-bound and a demo audience clicking
# repeatedly should queue rather than fire off several paid pipelines at once.
_lock = threading.Lock()

# Panorama size for ON-DEMAND generation, which is memory-bound in a way the
# offline pipeline is not. Stitching holds the direction grid, the accumulator
# and several full-canvas temporaries at once; at 5120x1564 that is comfortably
# past a 512 MB instance, and the process is OOM-killed mid-request. The host
# then answers 502 with no CORS header, so the browser reports a CORS error and
# the real cause is invisible.
#
# 2560 wide is the native resolution of a 13-frame fov-90 plan: about a sixth
# of the memory and a third of the Street View calls, still 7.1 px/degree.
# Raise both on a larger instance.
GEN_WIDTH = int(os.environ.get("STARRY_WIDTH", 2560))
GEN_TILE_FOV = float(os.environ.get("STARRY_TILE_FOV", 90))

# Public prefix the browser should use for generated files.
#
# Set this when the site reaches the service through a same-origin rewrite
# (e.g. STARRY_PUBLIC_BASE=/api/starry alongside a rewrite of /api/starry/* to
# this service). Media urls are then same-origin too, which removes CORS from
# the picture entirely -- and with it the whole class of failure where a 502,
# a rate-limit page or a bot challenge reaches the browser without a CORS
# header and is reported as "blocked by CORS policy", nowhere near the cause.
#
# Left unset, urls are absolute to this service, which needs CORS to work.
PUBLIC_BASE = os.environ.get("STARRY_PUBLIC_BASE", "").rstrip("/")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        # The site is served from a different port in development.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _origin(self) -> str:
        """This service's own base URL, as the client reached it.

        Taken from the request rather than configured, so the same code serves
        localhost in development and an https host behind Render's proxy in
        production. X-Forwarded-Proto is what carries the real scheme there.
        """
        proto = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip()
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host")             or f"127.0.0.1:{self.server.server_address[1]}"
        return f"{proto}://{host}"

    def _serve_media(self, path: str) -> None:
        """Serve a generated file out of the data directory.

        Path-checked against DATA_DIR: a request may only reach files the
        generator itself wrote, never anywhere else on the host.
        """
        rel = urllib.parse.unquote(path[len("/media/"):])
        target = (DATA_DIR / rel).resolve()
        try:
            target.relative_to(DATA_DIR.resolve())
        except ValueError:
            self._send(403, {"ok": False, "error": "outside the data directory"})
            return
        if not target.is_file():
            self._send(404, {"ok": False, "error": "not found"})
            return

        types = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
                 ".mp3": "audio/mpeg", ".json": "application/json"}
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", types.get(target.suffix.lower(),
                                                   "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        url = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(url.query)

        if url.path.startswith("/media/"):
            self._serve_media(url.path)
            return
        if url.path == "/health":
            self._send(200, {"ok": True})
            return
        if url.path == "/detect":
            self._detect(query)
            return
        if url.path != "/starry":
            self._send(404, {"ok": False, "error": "not found"})
            return

        try:
            lat = float(query["lat"][0])
            lng = float(query["lng"][0])
        except (KeyError, ValueError, IndexError):
            self._send(400, {"ok": False, "error": "lat and lng are required"})
            return
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            self._send(400, {"ok": False, "error": "lat/lng out of range"})
            return

        city = (query.get("city") or ["toronto"])[0]
        if not city.replace("-", "").isalnum():
            self._send(400, {"ok": False, "error": "bad city"})
            return

        cmd = [sys.executable, "starry_at.py", "--lat", str(lat), "--lng", str(lng),
               "--city", city, "--width", str(GEN_WIDTH),
               "--tile-fov", str(GEN_TILE_FOV)]
        if query.get("date"):
            cmd += ["--date", query["date"][0]]

        with _lock:
            proc = subprocess.run(cmd, cwd=PIPELINE_DIR, capture_output=True,
                                  text=True, timeout=600)
        if proc.returncode != 0:
            # Negative return codes are signals -- on a small instance that is
            # almost always the OOM killer, which is worth naming rather than
            # reporting as a generic failure.
            killed = proc.returncode < 0
            self._send(500, {
                "ok": False,
                "error": ("ran out of memory building the panorama"
                          if killed else "generation failed"),
                "returncode": proc.returncode,
                "detail": proc.stderr[-600:],
            })
            return
        try:
            summary = json.loads(proc.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            self._send(500, {"ok": False, "error": "unreadable result",
                             "detail": proc.stdout[-400:]})
            return

        # URLs must be ABSOLUTE and point at THIS service.
        #
        # They used to be site-relative ("/data/toronto/live/..."), which works
        # only while the generator and the site share a filesystem. Deployed as
        # a separate web service they do not: the images sit on the API's disk,
        # the static host has never heard of them, and every one 404s. So the
        # service serves its own output and says where it is.
        if summary.get("ok") and summary.get("dir"):
            rel = summary["dir"].replace("\\", "/").removeprefix("data/")
            root = PUBLIC_BASE or self._origin()
            base = f"{root}/media/{rel.removeprefix('/')}"
            for sky in summary.get("skies", {}).values():
                sky["url"] = f"{base}/{sky['image']}"
            summary["pano_url"] = f"{base}/pano.jpg"
            summary["night_url"] = f"{base}/night.jpg"
            summary["asset_base"] = base
        self._send(200 if summary.get("ok") else 422, summary)

    def _detect(self, query: dict) -> None:
        """Fixture boxes for a rendered pano: our fine-tuned YOLO over the
        equirect image, cached next to it. `pano` is the site URL of the image
        (must resolve inside web/public/data — no path escapes)."""
        from detect_pano import detect_equirect

        pano_url = (query.get("pano") or [""])[0]
        rel = pano_url.removeprefix("/data/").lstrip("/")
        pano_path = (DATA_DIR / rel).resolve()
        if not pano_path.is_relative_to(DATA_DIR.resolve()) or not pano_path.is_file():
            self._send(404, {"ok": False, "error": "pano not found"})
            return
        try:
            with _lock:  # detection shares the one-at-a-time queue
                payload = detect_equirect(pano_path)
        except Exception as err:  # surface, don't crash the server
            self._send(500, {"ok": False, "error": f"detection failed: {err}"})
            return
        self._send(200, {"ok": True, **payload})

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("  %s\n" % (fmt % args))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    # PORT and HOST come from the environment when deployed as a web service
    # (Render assigns the port and requires binding 0.0.0.0); the flags remain
    # for local use.
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8787)))
    ap.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    args = ap.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"starry service on http://{args.host}:{args.port}")
    print("  GET /starry?lat=43.6545&lng=-79.3832")
    print("  first click at a location takes ~40 s (panorama + relight); "
          "repeats are cached")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
