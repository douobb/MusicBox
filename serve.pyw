"""Music Box local server, meant to run windowless under pythonw (started by start-music-box.cmd).

Serves the player's static files and keeps one shared copy of the playlists so the PC and the phone see the same
lists: GET /api/playlists returns {"rev", "playlists"}; PUT replaces them, but only when the If-Match header carries
the revision the client last saw, so a device holding stale data cannot overwrite another device's edits.

Usage: pythonw serve.pyw [port] [data_dir]   (both optional; tests pass their own so they never touch real data)
"""
import http.server
import json
import os
import re
import sys
import threading

HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(HERE, "data")
STORE = os.path.join(DATA_DIR, "playlists.json")
API = "/api/playlists"
MAX_BODY = 5 * 1024 * 1024
VIDEO_ID = re.compile(r"[\w-]{11}", re.ASCII)
# Only these files are needed to run the local player. In particular, do not let the built-in static handler expose
# source notes, data, the extension source, or arbitrary files added to this directory later.
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/manifest.json": ("manifest.json", "application/manifest+json; charset=utf-8"),
    "/icons/icon-180.png": ("icons/icon-180.png", "image/png"),
    "/icons/icon-192.png": ("icons/icon-192.png", "image/png"),
    "/icons/icon-512.png": ("icons/icon-512.png", "image/png"),
    "/icons/music-box.ico": ("icons/music-box.ico", "image/vnd.microsoft.icon"),
}
# Only answer when addressed by a name we expect: a bare machine name (localhost, or the Tailscale short name such as
# "node"), 127.0.0.1, or this machine's full Tailscale name. A hostile web page that points its own domain at 127.0.0.1
# (DNS rebinding) arrives with that dotted domain in the Host header and is refused.
ALLOWED_HOST = re.compile(r"([a-z0-9-]+|127\.0\.0\.1|[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net)(:\d+)?", re.IGNORECASE)
lock = threading.Lock()


def read_store():
    """Current {"rev", "playlists"}. A missing file is an empty store; a corrupt one raises so nobody overwrites it."""
    try:
        with open(STORE, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {"rev": 0, "playlists": []}


def write_store(store):
    """Write via a temp file so a crash never leaves half a file, and keep the previous version as .bak."""
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = STORE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(store, f, ensure_ascii=False)
    if os.path.exists(STORE):
        os.replace(STORE, STORE + ".bak")
    os.replace(tmp, STORE)


def clean(playlists):
    """Rebuild the uploaded playlists keeping only known fields; raise ValueError when the shape is wrong."""
    if not isinstance(playlists, list):
        raise ValueError("playlists must be a list")
    out = []
    for p in playlists:
        if not isinstance(p, dict) or not all(isinstance(p.get(k), str) and p[k] for k in ("id", "name")):
            raise ValueError("bad playlist")
        if not isinstance(p.get("tracks"), list):
            raise ValueError("bad playlist tracks")
        tracks = []
        for t in p["tracks"]:
            if not isinstance(t, dict) or not isinstance(t.get("id"), str) or not VIDEO_ID.fullmatch(t["id"]):
                raise ValueError("bad track")
            title, channel = t.get("title"), t.get("channel")
            tracks.append(
                {
                    "id": t["id"],
                    "title": title[:300] if isinstance(title, str) else t["id"],
                    "channel": channel[:200] if isinstance(channel, str) else "",
                }
            )
        out.append({"id": p["id"][:64], "name": p["name"][:40], "tracks": tracks})
    return out


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # pythonw has no stderr; the default logger would crash every request

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # reopening the window always picks up edited files
        super().end_headers()

    def send_json(self, code, obj):
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._finish_payload(body)

    def _finish_payload(self, body, content_type=None, extra_headers=None):
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in extra_headers or ():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def serve_static(self):
        """Serve one explicitly listed asset; never delegate a miss to SimpleHTTPRequestHandler."""
        path = self.path.partition("?")[0]
        asset = STATIC_FILES.get(path)
        if asset is None:
            return self.send_json(404, {"error": "not found"})

        relative_path, content_type = asset
        file_path = os.path.join(HERE, relative_path)
        try:
            # Resolve the allowlisted path and ensure neither it nor a parent directory can escape via a symlink.
            resolved = os.path.realpath(file_path)
            if os.path.normcase(resolved) != os.path.normcase(os.path.abspath(file_path)) or not os.path.isfile(resolved):
                return self.send_json(404, {"error": "not found"})
            with open(resolved, "rb") as f:
                body = f.read()
        except (OSError, ValueError):
            return self.send_json(404, {"error": "not found"})

        self.send_response(200)
        self._finish_payload(body, content_type)

    def host_ok(self):
        return bool(ALLOWED_HOST.fullmatch(self.headers.get("Host", "")))

    def do_GET(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "unexpected host"})
        if self.path.partition("?")[0] != API:
            return self.serve_static()
        with lock:
            store = read_store()
        return self.send_json(200, store)

    def do_HEAD(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "unexpected host"})
        if self.path.partition("?")[0] == API:
            body = json.dumps({"error": "method not allowed"}, ensure_ascii=False).encode("utf-8")
            self.send_response(405)
            return self._finish_payload(body, "application/json; charset=utf-8", (("Allow", "GET, PUT"),))
        return self.serve_static()

    def do_PUT(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "unexpected host"})
        if self.path != API:
            return self.send_json(404, {"error": "not found"})
        # Requiring JSON plus If-Match also means a cross-site page cannot send this without a CORS preflight,
        # which this server never approves.
        if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json":
            return self.send_json(415, {"error": "expected application/json"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= MAX_BODY:
                return self.send_json(413, {"error": "bad length"})
            playlists = clean(json.loads(self.rfile.read(length).decode("utf-8")))
        except ValueError as e:  # includes bad JSON and bad UTF-8
            return self.send_json(400, {"error": str(e)})
        with lock:
            store = read_store()
            if self.headers.get("If-Match") != str(store["rev"]):
                return self.send_json(409, {"rev": store["rev"]})
            store = {"rev": store["rev"] + 1, "playlists": playlists}
            write_store(store)
        return self.send_json(200, {"rev": store["rev"]})


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = False  # a second copy fails to bind and exits, so repeat launches never pile up


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    if len(sys.argv) > 2:
        DATA_DIR = sys.argv[2]
        STORE = os.path.join(DATA_DIR, "playlists.json")
    Server(("127.0.0.1", port), Handler).serve_forever()
