import os
import tempfile
import unittest
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from bridge import SafeStore, AccessDenied, detect_optional_backends


class TestSafeStore(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, "plates")
        self.outside = os.path.join(self.tmp.name, "secret")
        os.makedirs(self.root)
        os.makedirs(self.outside)
        with open(os.path.join(self.root, "A01_ch1.tif"), "wb") as f:
            f.write(b"II*\x00")
        with open(os.path.join(self.root, "notes.exe"), "wb") as f:
            f.write(b"nope")
        os.makedirs(os.path.join(self.root, "plate.zarr", "0"))
        with open(os.path.join(self.root, "plate.zarr", ".zattrs"), "wb") as f:
            f.write(b'{"multiscales":[]}')
        with open(os.path.join(self.root, "plate.zarr", "0", "0.0"), "wb") as f:
            f.write(b"\x01\x02")
        with open(os.path.join(self.outside, "secret.tif"), "wb") as f:
            f.write(b"secret")
        self.store = SafeStore(roots=[self.root], buckets=["my-lab/hci"])

    def tearDown(self):
        self.tmp.cleanup()

    def test_list_filters_extensions_and_allows_zarr(self):
        res = self.store.list_location(self.root)
        self.assertIn("A01_ch1.tif", res["files"])
        self.assertIn("plate.zarr/.zattrs", res["files"])
        self.assertIn("plate.zarr/0/0.0", res["files"])
        self.assertNotIn("notes.exe", res["files"])

    def test_blocks_outside_root(self):
        with self.assertRaises(AccessDenied):
            self.store.list_location(self.outside)

    def test_blocks_path_traversal(self):
        with self.assertRaises(AccessDenied):
            self.store.read_file(self.root, "../secret/secret.tif")

    def test_blocks_disallowed_extension(self):
        with self.assertRaises(AccessDenied):
            self.store.read_file(self.root, "notes.exe")

    def test_reads_valid_image_and_zarr(self):
        data, _ = self.store.read_file(self.root, "A01_ch1.tif")
        self.assertEqual(data, b"II*\x00")
        zdata, _ = self.store.read_file(self.root, "plate.zarr/.zattrs")
        self.assertEqual(zdata, b'{"multiscales":[]}')

    def test_s3_allowlist(self):
        b, p = self.store.validate_s3("s3://my-lab/hci/plate1")
        self.assertEqual((b, p), ("my-lab", "hci/plate1"))
        with self.assertRaises(AccessDenied):
            self.store.validate_s3("s3://other-bucket/private")

    def test_detect_optional_backends_schema(self):
        b = detect_optional_backends()
        for key in ("cellpose", "stardist", "bioio", "nd2", "aicspylibczi", "readlif", "zarr"):
            self.assertIn(key, b)
            self.assertIsInstance(b[key]["available"], bool)


if __name__ == "__main__":
    unittest.main()
