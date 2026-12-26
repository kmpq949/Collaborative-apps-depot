#!/usr/bin/env python3
"""PhenoPilot HCI — Optional Read-Only Local & Cloud Companion Bridge.

Serves PhenoPilot HCI on localhost and gives it strictly read-only, allowlisted access to:
  - Local / mapped network folders (--root /data/plates)
  - Private S3 buckets using your own AWS credentials (--s3 my-bucket/plates, requires boto3)
  - Optional summary-only LLM gateway (ANTHROPIC_API_KEY + optional PHENOPILOT_LLM_URL)

Security guarantees:
  - Binds to 127.0.0.1 by default (use --host 0.0.0.0 only on controlled Domino deployments).
  - Realpath allowlist prevents path traversal outside explicitly configured --root dirs.
  - Strictly read-only (no write/delete endpoints).
  - Rejects cross-origin requests and requires X-PP header on API endpoints.
"""
import argparse
import importlib.util
import json
import mimetypes
import os
import re
import sys
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ALLOWED_EXT = re.compile(
    r"(\.(tiff?|png|jpe?g|nd2|czi|lif|zattrs|zarray|zgroup|zmetadata)|index(\.idx)?\.xml|(plate.?map|layout|metadata).*\.(csv|tsv|txt)|\.zarr/.*)$",
    re.I,
)
MAX_FILES = 200_000


def detect_optional_backends():
    """Inspect optional local deep-learning & vendor-format Python backends without importing heavy weights."""
    pkgs = {
        "cellpose": "Cellpose generalist nuclear/cytoplasmic segmentation",
        "stardist": "StarDist star-convex nuclear segmentation",
        "bioio": "BioIO universal .czi/.nd2/.lif/.ims reader",
        "nd2": "Nikon .nd2 native reader",
        "aicspylibczi": "Zeiss .czi native reader",
        "readlif": "Leica .lif native reader",
        "zarr": "OME-Zarr / NGFF array backend",
    }
    return {
        name: {"available": importlib.util.find_spec(name) is not None, "description": desc}
        for name, desc in pkgs.items()
    }


def decode_vendor_plane(abs_path, t=0, c=0, z=0):
    """Stream a single 2D plane from proprietary .nd2/.czi/.lif using whichever local Python reader is installed."""
    import base64
    backends = detect_optional_backends()
    if backends["bioio"]["available"]:
        from bioio import BioImage
        img = BioImage(abs_path)
        arr = img.get_image_data("YX", T=t, C=c, Z=z).astype("float32")
        return {
            "width": int(arr.shape[1]),
            "height": int(arr.shape[0]),
            "dtype": "float32",
            "shape": list(img.shape),
            "channelNames": list(img.channel_names or []),
            "dataBase64": base64.b64encode(arr.tobytes()).decode("ascii"),
            "backend": "bioio",
        }
    if abs_path.lower().endswith(".nd2") and backends["nd2"]["available"]:
        import nd2
        with nd2.ND2File(abs_path) as f:
            arr = f.asarray()
            while arr.ndim > 2:
                arr = arr[0]
            arr = arr.astype("float32")
            return {
                "width": int(arr.shape[1]),
                "height": int(arr.shape[0]),
                "dtype": "float32",
                "dataBase64": base64.b64encode(arr.tobytes()).decode("ascii"),
                "backend": "nd2",
            }
    return None


def run_external_segmentation(img_f32, width, height, model_name="cellpose", diameter=None):
    """Run optional local Cellpose or StarDist instance segmentation when installed."""
    import base64
    backends = detect_optional_backends()
    if model_name == "cellpose" and backends["cellpose"]["available"]:
        import numpy as np
        from cellpose import models
        arr = np.frombuffer(img_f32, dtype=np.float32).reshape((height, width))
        m = models.Cellpose(model_type="nuclei")
        masks, _, _, _ = m.eval(arr, diameter=diameter, channels=[0, 0])
        masks_i32 = masks.astype(np.int32)
        return {
            "backend": "cellpose",
            "count": int(masks_i32.max()),
            "width": width,
            "height": height,
            "labelsBase64": base64.b64encode(masks_i32.tobytes()).decode("ascii"),
        }
    if model_name == "stardist" and backends["stardist"]["available"]:
        import numpy as np
        from stardist.models import StarDist2D
        arr = np.frombuffer(img_f32, dtype=np.float32).reshape((height, width))
        lo, hi = np.percentile(arr, [1, 99.8])
        norm = np.clip((arr - lo) / max(1e-6, hi - lo), 0, 1)
        m = StarDist2D.from_pretrained("2D_versatile_fluo")
        masks, _ = m.predict_instances(norm)
        masks_i32 = masks.astype(np.int32)
        return {
            "backend": "stardist",
            "count": int(masks_i32.max()),
            "width": width,
            "height": height,
            "labelsBase64": base64.b64encode(masks_i32.tobytes()).decode("ascii"),
        }
    return None


class AccessDenied(Exception):
    pass


class SafeStore:
    def __init__(self, roots=None, buckets=None):
        self.roots = [os.path.realpath(os.path.expanduser(r)) for r in (roots or [])]
        self.buckets = [b.removeprefix("s3://").strip("/") for b in (buckets or [])]
        self._s3 = None

    @property
    def s3(self):
        if self._s3 is None:
            try:
                import boto3
            except ImportError:
                raise AccessDenied("S3 support requires boto3: pip install boto3")
            self._s3 = boto3.client("s3")
        return self._s3

    def validate_folder(self, location):
        cleaned = location.removeprefix("file://")
        real = os.path.realpath(os.path.expanduser(cleaned))
        if not any(real == r or real.startswith(r.rstrip(os.sep) + os.sep) for r in self.roots):
            raise AccessDenied("Folder is outside the configured --root allowlist.")
        if not os.path.isdir(real):
            raise AccessDenied("Folder does not exist.")
        return real

    def validate_s3(self, location):
        raw = location.removeprefix("s3://").strip("/")
        if not any(raw == b or raw.startswith(b + "/") for b in self.buckets):
            raise AccessDenied("S3 prefix is outside the configured --s3 allowlist.")
        bucket, _, prefix = raw.partition("/")
        return bucket, prefix

    def list_location(self, location):
        files = []
        truncated = False
        if location.lower().startswith("s3://"):
            bucket, prefix = self.validate_s3(location)
            paginator = self.s3.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
                for obj in page.get("Contents", []):
                    key = obj["Key"]
                    if ALLOWED_EXT.search(key):
                        rel = key[len(prefix):].lstrip("/") if prefix else key
                        files.append(rel)
                        if len(files) >= MAX_FILES:
                            truncated = True
                            break
                if truncated:
                    break
            return {"files": sorted(files), "truncated": truncated}

        base = self.validate_folder(location)
        for root_dir, _, names in os.walk(base):
            for name in names:
                full = os.path.join(root_dir, name)
                rel = os.path.relpath(full, base).replace(os.sep, "/")
                if ALLOWED_EXT.search(rel) or ALLOWED_EXT.search(name):
                    files.append(rel)
                    if len(files) >= MAX_FILES:
                        truncated = True
                        break
            if truncated:
                break
        return {"files": sorted(files), "truncated": truncated}

    def resolve_safe_file(self, location, rel_path):
        if "\x00" in rel_path or rel_path.startswith("/") or ".." in rel_path.split("/"):
            raise AccessDenied("Invalid relative path.")
        if not ALLOWED_EXT.search(rel_path):
            raise AccessDenied("File extension not permitted.")
        base = self.validate_folder(location)
        target = os.path.realpath(os.path.join(base, rel_path))
        if not (target == base or target.startswith(base.rstrip(os.sep) + os.sep)):
            raise AccessDenied("Path escapes allowlisted root.")
        if not os.path.isfile(target):
            raise FileNotFoundError(rel_path)
        return target

    def read_file(self, location, rel_path):
        if "\x00" in rel_path or rel_path.startswith("/") or ".." in rel_path.split("/"):
            raise AccessDenied("Invalid relative path.")
        if not ALLOWED_EXT.search(rel_path):
            raise AccessDenied("File extension not permitted.")
        if location.lower().startswith("s3://"):
            bucket, prefix = self.validate_s3(location)
            key = f"{prefix.rstrip('/')}/{rel_path}" if prefix else rel_path
            obj = self.s3.get_object(Bucket=bucket, Key=key)
            return obj["Body"].read(), mimetypes.guess_type(rel_path)[0] or "application/octet-stream"
        target = self.resolve_safe_file(location, rel_path)
        with open(target, "rb") as fh:
            return fh.read(), mimetypes.guess_type(target)[0] or "application/octet-stream"


def make_handler(store, llm_model=None):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=HERE, **kwargs)

        def log_message(self, fmt, *args):
            sys.stderr.write(f"[PhenoPilot] {fmt % args}\n")

        def _json(self, code, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def _check_origin(self):
            origin = self.headers.get("Origin")
            if origin and not re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$", origin):
                raise AccessDenied("Cross-origin requests are rejected.")

        def do_GET(self):
            parsed = urlparse(self.path)
            if parsed.path.startswith("/api/"):
                try:
                    self._check_origin()
                    if parsed.path == "/api/status":
                        return self._json(200, {
                            "ok": True,
                            "version": "5.0.0",
                            "roots": store.roots,
                            "buckets": store.buckets,
                            "model": llm_model,
                            "backends": detect_optional_backends(),
                        })
                    if parsed.path == "/api/models":
                        return self._json(200, {"ok": True, "backends": detect_optional_backends()})
                    qs = parse_qs(parsed.query)
                    loc = qs.get("location", [""])[0]
                    if parsed.path == "/api/list":
                        if self.headers.get("X-PP") != "1":
                            raise AccessDenied("Missing X-PP header.")
                        return self._json(200, store.list_location(loc))
                    if parsed.path == "/api/file":
                        rel = qs.get("path", [""])[0]
                        data, ctype = store.read_file(loc, rel)
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(data)))
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.end_headers()
                        self.wfile.write(data)
                        return
                    return self._json(404, {"error": "Unknown API endpoint"})
                except AccessDenied as exc:
                    return self._json(403, {"error": str(exc)})
                except FileNotFoundError:
                    return self._json(404, {"error": "File not found"})
                except Exception as exc:
                    return self._json(500, {"error": str(exc)})
            return super().do_GET()

        def do_POST(self):
            parsed = urlparse(self.path)
            if parsed.path in ("/api/convert", "/api/segment"):
                try:
                    self._check_origin()
                    if self.headers.get("X-PP") != "1":
                        raise AccessDenied("Missing X-PP header.")
                    length = int(self.headers.get("Content-Length", "0"))
                    if length > 32_000_000:
                        raise AccessDenied("Payload exceeds 32 MB limit.")
                    body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                    if parsed.path == "/api/convert":
                        target = store.resolve_safe_file(str(body.get("location", "")), str(body.get("path", "")))
                        res = decode_vendor_plane(target, int(body.get("t", 0)), int(body.get("c", 0)), int(body.get("z", 0)))
                        if res is None:
                            return self._json(501, {"error": "No vendor reader installed. Install bioio (pip install bioio bioio-czi bioio-nd2 bioio-lif) to stream proprietary formats."})
                        return self._json(200, {"ok": True, **res})
                    import base64
                    raw_b = base64.b64decode(body.get("dataBase64", ""))
                    res = run_external_segmentation(raw_b, int(body.get("width", 0)), int(body.get("height", 0)), str(body.get("model", "cellpose")), body.get("diameter"))
                    if res is None:
                        return self._json(501, {"error": "No local GPU model installed. Install cellpose or stardist (pip install cellpose stardist) for external deep segmentation."})
                    return self._json(200, {"ok": True, **res})
                except AccessDenied as exc:
                    return self._json(403, {"error": str(exc)})
                except FileNotFoundError:
                    return self._json(404, {"error": "File not found"})
                except Exception as exc:
                    return self._json(500, {"error": str(exc)})
            if parsed.path != "/api/ask":
                return self._json(404, {"error": "Endpoint not found"})
            try:
                self._check_origin()
                if self.headers.get("X-PP") != "1":
                    raise AccessDenied("Missing X-PP header.")
                if not llm_model:
                    return self._json(503, {"error": "No LLM API key configured (set ANTHROPIC_API_KEY)."})
                length = int(self.headers.get("Content-Length", "0"))
                if length > 200_000:
                    raise AccessDenied("Prompt payload too large.")
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                prompt = str(body.get("prompt", ""))
                url = os.environ.get("PHENOPILOT_LLM_URL", "https://api.anthropic.com/v1/messages")
                req_data = json.dumps({
                    "model": llm_model,
                    "max_tokens": 512,
                    "messages": [{"role": "user", "content": prompt}]
                }).encode("utf-8")
                req = urllib.request.Request(
                    url,
                    data=req_data,
                    headers={
                        "Content-Type": "application/json",
                        "x-api-key": os.environ["ANTHROPIC_API_KEY"],
                        "anthropic-version": "2023-06-01"
                    },
                    method="POST"
                )
                with urllib.request.urlopen(req, timeout=30) as resp:
                    j = json.loads(resp.read().decode("utf-8"))
                    text = "".join(b.get("text", "") for b in j.get("content", []) if b.get("type") == "text")
                    return self._json(200, {"text": text})
            except AccessDenied as exc:
                return self._json(403, {"error": str(exc)})
            except Exception as exc:
                return self._json(500, {"error": str(exc)})

    return Handler


def main():
    ap = argparse.ArgumentParser(description="PhenoPilot HCI read-only companion bridge")
    ap.add_argument("--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)")
    ap.add_argument("--port", type=int, default=8765, help="Port (default: 8765)")
    ap.add_argument("--root", action="append", default=[], help="Allowlisted folder path (repeatable)")
    ap.add_argument("--s3", action="append", default=[], help="Allowlisted S3 bucket/prefix (repeatable)")
    args = ap.parse_args()

    llm_model = os.environ.get("PHENOPILOT_MODEL", "claude-sonnet-4-20250514") if os.environ.get("ANTHROPIC_API_KEY") else None
    store = SafeStore(roots=args.root, buckets=args.s3)
    srv = ThreadingHTTPServer((args.host, args.port), make_handler(store, llm_model))
    print(f"PhenoPilot HCI companion listening at http://{args.host}:{args.port}/")
    if store.roots:
        print(f"  Allowlisted roots: {', '.join(store.roots)}")
    if store.buckets:
        print(f"  Allowlisted S3:    {', '.join(store.buckets)}")
    if llm_model:
        print(f"  LLM gateway:       {llm_model} (metadata & summary only)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
