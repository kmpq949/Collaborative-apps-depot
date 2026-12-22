import os
import tempfile
import unittest
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from bridge import SafeStore, AccessDenied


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
        with open(os.path.join(self.outside, "secret.tif"), "wb") as f:
            f.write(b"secret")
        self.store = SafeStore(roots=[self.root], buckets=["my-lab/hci"])

    def tearDown(self):
        self.tmp.cleanup()

    def test_list_filters_extensions(self):
        res = self.store.list_location(self.root)
        self.assertEqual(res["files"], ["A01_ch1.tif"])

    def test_blocks_outside_root(self):
        with self.assertRaises(AccessDenied):
            self.store.list_location(self.outside)

    def test_blocks_path_traversal(self):
        with self.assertRaises(AccessDenied):
            self.store.read_file(self.root, "../secret/secret.tif")

    def test_blocks_disallowed_extension(self):
        with self.assertRaises(AccessDenied):
            self.store.read_file(self.root, "notes.exe")

    def test_reads_valid_image(self):
        data, _ = self.store.read_file(self.root, "A01_ch1.tif")
        self.assertEqual(data, b"II*\x00")

    def test_s3_allowlist(self):
        b, p = self.store.validate_s3("s3://my-lab/hci/plate1")
        self.assertEqual((b, p), ("my-lab", "hci/plate1"))
        with self.assertRaises(AccessDenied):
            self.store.validate_s3("s3://other-bucket/private")


if __name__ == "__main__":
    unittest.main()
