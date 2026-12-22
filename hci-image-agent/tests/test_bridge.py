import http.client, os, sys, tempfile, threading, unittest
from http.server import ThreadingHTTPServer
from urllib.parse import quote

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import bridge


class Bridge(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.tmp.name
        os.makedirs(t + "/ok/sub"), os.makedirs(t + "/ok2")
        for p in ("/ok/a.tif", "/ok/sub/b.tif", "/ok/notes.docx", "/ok2/secret.tif", "/ok/Index.xml"):
            with open(t + p, "w") as f:
                f.write("x")
        os.symlink(t + "/ok2/secret.tif", t + "/ok/link.tif")
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), None)
        self.port = self.srv.server_port
        self.srv.RequestHandlerClass = bridge.handler(bridge.Store([t + "/ok"], ["b/allowed"]), "KEY", False, self.port)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown(), self.srv.server_close(), self.tmp.cleanup()

    def get(self, path, cookie="hci=KEY", host=None, method="GET", headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port)
        c.request(method, path, headers={"Cookie": cookie, "Host": host or f"127.0.0.1:{self.port}", **(headers or {})})
        r = c.getresponse()
        return r.status, r.read().decode(errors="replace"), r

    def q(self, loc, path=None):
        return self.get(f"/api/{'file' if path else 'list'}?location={quote(loc)}" + (f"&path={quote(path)}" if path else ""))

    def test_list_and_read(self):
        s, b, _ = self.q(self.tmp.name + "/ok")
        self.assertEqual(s, 200)
        self.assertIn("sub/b.tif", b)
        self.assertNotIn("docx", b)
        self.assertEqual(self.q(self.tmp.name + "/ok", "sub/b.tif")[:2], (200, "x"))

    def test_cannot_leave_the_folder(self):
        ok = self.tmp.name + "/ok"
        self.assertEqual(self.q(self.tmp.name + "/ok2")[0], 403)  # sibling sharing a name prefix
        self.assertEqual(self.q(ok, "../ok2/secret.tif")[0], 403)
        self.assertEqual(self.q(ok, self.tmp.name + "/ok2/secret.tif")[0], 403)
        self.assertEqual(self.q(ok, "link.tif")[0], 403)
        self.assertEqual(self.q(ok, "notes.docx")[0], 403)
        self.assertEqual(self.q("s3://b/other")[0], 403)
        self.assertEqual(self.q("s3://b/allowed/../other")[0], 403)

    def test_needs_key_and_own_host(self):
        self.assertEqual(self.get("/api/status", cookie="")[0], 403)
        self.assertEqual(self.get("/api/status", cookie="hci=nope")[0], 403)
        self.assertEqual(self.get("/api/status", host="evil.example")[0], 403)
        self.assertEqual(self.get("/api/status")[0], 200)
        s, _, r = self.get("/?key=KEY", cookie="")
        self.assertEqual(s, 302)
        self.assertIn("HttpOnly", r.getheader("Set-Cookie"))

    def test_static_is_limited_and_post_guarded(self):
        self.assertEqual(self.get("/index.html")[0], 200)
        self.assertEqual(self.get("/bridge.py")[0], 404)
        self.assertEqual(self.get("/js/../bridge.py")[0], 404)
        self.assertEqual(self.get("/api/ask", method="POST")[0], 403)


if __name__ == "__main__":
    unittest.main()
