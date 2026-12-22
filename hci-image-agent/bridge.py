#!/usr/bin/env python3
"""HCI Image Agent companion.

Serves the app and gives it read-only access to folders you allow (local, network share)
and, with boto3 installed, to S3 using your own AWS credentials.

    python3 bridge.py --root /data/plates --root //server/imaging
    python3 bridge.py --s3 my-bucket/hci

Images go from the folder to your browser and nowhere else. Optional language model:
set ANTHROPIC_API_KEY (and HCI_MODEL_URL for a company gateway). Only summary numbers are sent.
"""
import argparse, hmac, json, mimetypes, os, re, secrets, sys, urllib.request
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
WANT = re.compile(r"(\.(tiff?|png|jpe?g)|index(\.idx)?\.xml|plate.?map.*\.(csv|tsv|txt))$", re.I)
LIMIT = 200_000


class Denied(Exception):
    pass


class Store:
    def __init__(self, roots, buckets):
        self.roots = [os.path.realpath(os.path.expanduser(r)) for r in roots]
        self.buckets = [b.removeprefix("s3://").strip("/") for b in buckets]
        self._s3 = None

    @property
    def s3(self):
        if self._s3 is None:
            try:
                import boto3
            except ImportError:
                raise Denied("S3 needs boto3: pip install boto3")
            self._s3 = boto3.client("s3")
        return self._s3

    def folder(self, location):
        p = os.path.realpath(os.path.expanduser(location.removeprefix("file://")))
        if not any(p == r or p.startswith(r.rstrip(os.sep) + os.sep) for r in self.roots):
            raise Denied("That folder is outside the folders this companion was started with. Restart it with --root for that folder.")
        return p

    def bucket(self, location):
        name, _, prefix = location[5:].partition("/")
        full = f"{name}/{prefix}".rstrip("/")
        if ".." in prefix.split("/") or not any(full == b or full.startswith(b + "/") for b in self.buckets):
            raise Denied("That bucket is not allowed. Restart the companion with --s3 for it.")
        return name, prefix

    def list(self, location):
        files, cut = [], False
        if location.lower().startswith("s3://"):
            name, prefix = self.bucket(location)
            prefix = prefix.rstrip("/") + "/" if prefix else ""
            for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=name, Prefix=prefix):
                files += [o["Key"][len(prefix):] for o in page.get("Contents", []) if WANT.search(o["Key"])]
                if len(files) >= LIMIT:
                    cut = True
                    break
        else:
            base = self.folder(location)
            if os.path.isfile(base):
                return [os.path.basename(base)], False
            if not os.path.isdir(base):
                raise FileNotFoundError("There is no folder at that path.")
            for d, subs, names in os.walk(base):
                subs.sort()
                files += [os.path.relpath(os.path.join(d, n), base).replace(os.sep, "/") for n in sorted(names) if WANT.search(n)]
                if len(files) >= LIMIT:
                    cut = True
                    break
        return files[:LIMIT], cut

    def read(self, location, path):
        if not WANT.search(path):
            raise Denied("Only images, Index.xml and plate maps can be read.")
        if location.lower().startswith("s3://"):
            name, prefix = self.bucket(location)
            key = (prefix.rstrip("/") + "/" if prefix else "") + path
            self.bucket(f"s3://{name}/{key}")
            return self.s3.get_object(Bucket=name, Key=key)["Body"].read()
        base = self.folder(location)
        full = base if os.path.isfile(base) else os.path.join(base, path)
        with open(self.folder(full), "rb") as f:  # resolved again, so links cannot lead outside
            return f.read()


def ask_model(prompt):
    url = os.environ.get("HCI_MODEL_URL", "https://api.anthropic.com/v1/messages")
    body = {"model": os.environ.get("HCI_MODEL", "claude-sonnet-5-6"), "max_tokens": 1500, "messages": [{"role": "user", "content": prompt}]}
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": os.environ["ANTHROPIC_API_KEY"]})
    with urllib.request.urlopen(req, timeout=120) as r:
        return "".join(b.get("text", "") for b in json.load(r)["content"])


def handler(store, key, shared, port):
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class H(SimpleHTTPRequestHandler):
        def __init__(self, *a, **k):
            super().__init__(*a, directory=HERE, **k)

        def log_message(self, *a):
            pass

        def end_headers(self):
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def reply(self, code, data, kind="application/json"):
            data = data if isinstance(data, bytes) else json.dumps(data).encode()
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def trusted(self):
            """Loopback only accepts its own address (stops DNS rebinding) and the key from the start-up link."""
            if shared:
                return True
            jar = SimpleCookie(self.headers.get("Cookie", ""))
            return self.headers.get("Host") in hosts and "hci" in jar and hmac.compare_digest(jar["hci"].value.encode(), key.encode())

        def do_GET(self):
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if not u.path.startswith("/api/"):
                if not shared and self.headers.get("Host") in hosts and hmac.compare_digest(q.get("key", "").encode(), key.encode()):
                    self.send_response(302)
                    self.send_header("Set-Cookie", f"hci={key}; HttpOnly; SameSite=Strict; Path=/")
                    self.send_header("Location", "/")
                    self.end_headers()
                    return
                rel = unquote(u.path).lstrip("/")
                if rel and not re.match(r"^(index\.html|js/[\w-]+\.js|css/[\w-]+\.css)$", rel):
                    return self.reply(404, {"error": "Not found"})
                return super().do_GET()
            if not self.trusted():
                return self.reply(403, {"error": "Open the app with the link the companion printed when it started."})
            try:
                if u.path == "/api/status":
                    model = os.environ.get("HCI_MODEL", "claude-sonnet-5-6") if os.environ.get("ANTHROPIC_API_KEY") else None
                    return self.reply(200, {"companion": True, "roots": store.roots, "s3": store.buckets, "model": model})
                if u.path == "/api/list":
                    files, cut = store.list(q["location"])
                    return self.reply(200, {"files": files, "truncated": cut})
                if u.path == "/api/file":
                    return self.reply(200, store.read(q["location"], q["path"]), mimetypes.guess_type(q["path"])[0] or "application/octet-stream")
                return self.reply(404, {"error": "Not found"})
            except Denied as e:
                return self.reply(403, {"error": str(e)})
            except FileNotFoundError:
                return self.reply(404, {"error": "There is nothing at that path."})
            except KeyError as e:
                return self.reply(400, {"error": f"Missing {e}"})
            except Exception as e:
                return self.reply(502, {"error": f"{type(e).__name__}: {e}"})

        def do_HEAD(self):
            self.send_error(405)

        def do_POST(self):
            # The custom header forces a CORS preflight, which this server never grants to other sites.
            if self.path != "/api/ask" or not self.trusted() or self.headers.get("X-HCI") != "1":
                return self.reply(403, {"error": "Not allowed"})
            if not os.environ.get("ANTHROPIC_API_KEY"):
                return self.reply(400, {"error": "No language model is set up"})
            n = int(self.headers.get("Content-Length", 0))
            if n > 400_000:
                return self.reply(413, {"error": "Question too large"})
            try:
                self.reply(200, {"text": ask_model(json.loads(self.rfile.read(n))["prompt"])})
            except Exception as e:
                self.reply(502, {"error": f"{type(e).__name__}: {e}"})

    return H


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--root", action="append", default=[], help="folder the app may read (repeatable)")
    p.add_argument("--s3", action="append", default=[], help="bucket or bucket/prefix the app may read (repeatable)")
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("--shared", action="store_true", help="listen on all addresses with no key. Only behind a platform that signs users in, such as Domino")
    a = p.parse_args()
    if not a.root and not a.s3:
        print("Note: no --root or --s3 given, so only the file picker and demo will work.", file=sys.stderr)
    key = secrets.token_urlsafe(24)
    srv = ThreadingHTTPServer(("0.0.0.0" if a.shared else "127.0.0.1", a.port), handler(Store(a.root, a.s3), key, a.shared, a.port))
    print("Serving on port %d (shared)" % a.port if a.shared else f"Open this link: http://127.0.0.1:{a.port}/?key={key}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
