import http.client
import importlib.machinery
import importlib.util
import json
import os
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]


def load_module(name, path):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


serve = load_module("musicbox_serve", ROOT / "serve.pyw")
pack_pages = load_module("musicbox_pack_pages", ROOT / "scripts" / "pack_pages.py")


class LocalServerTests(unittest.TestCase):
    def setUp(self):
        self.data = tempfile.TemporaryDirectory()
        serve.DATA_DIR = self.data.name
        serve.STORE = str(Path(self.data.name) / "playlists.json")
        self.server = serve.Server(("127.0.0.1", 0), serve.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.data.cleanup()

    def request(self, method, path, host="localhost", body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        request_headers = {"Host": host}
        if headers:
            request_headers.update(headers)
        connection.request(method, path, body=body, headers=request_headers)
        response = connection.getresponse()
        result = (response.status, dict(response.getheaders()), response.read())
        connection.close()
        return result

    def test_serves_only_explicit_static_files_with_get_and_head(self):
        status, headers, body = self.request("GET", "/?cache=1")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertTrue(body)

        head_status, head_headers, head_body = self.request("HEAD", "/app.js")
        self.assertEqual(head_status, 200)
        self.assertGreater(int(head_headers["Content-Length"]), 0)
        self.assertEqual(head_body, b"")

        for path in (
            "/README.md",
            "/TODO.md",
            "/data/",
            "/data/playlists.json",
            "/docs/private/MusicBox_Roadmap.md",
            "/ambient-extension/manifest.json",
            "/icons/",
            "/api/other",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)

    def test_host_gate_applies_to_get_and_head(self):
        self.assertEqual(self.request("GET", "/")[0], 200)
        self.assertEqual(self.request("GET", "/", host="attacker.example")[0], 403)
        status, _, body = self.request("HEAD", "/", host="attacker.example")
        self.assertEqual(status, 403)
        self.assertEqual(body, b"")

    def test_symlink_to_private_file_is_not_served(self):
        with tempfile.TemporaryDirectory() as web_root:
            root = Path(web_root)
            (root / "private.txt").write_text("private", encoding="utf-8")
            alias = root / "published.txt"
            try:
                os.symlink(root / "private.txt", alias)
            except (OSError, NotImplementedError) as exc:
                self.skipTest(f"symlink creation is unavailable: {exc}")

            with patch.object(serve, "HERE", web_root), patch.dict(
                serve.STATIC_FILES, {"/private-alias": ("published.txt", "text/plain")}
            ):
                self.assertEqual(self.request("GET", "/private-alias")[0], 404)

    def test_playlist_api_keeps_get_and_put_in_isolated_temp_data(self):
        status, _, body = self.request("GET", "/api/playlists?cache=0")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"rev": 0, "playlists": []})

        playlist = {"id": "test-list", "name": "Test", "tracks": [{"id": "abcdefghijk"}]}
        status, _, body = self.request(
            "PUT",
            "/api/playlists",
            body=json.dumps([playlist]),
            headers={"Content-Type": "application/json", "If-Match": "0"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"rev": 1})
        self.assertTrue(Path(serve.STORE).is_file())

        status, _, body = self.request("GET", "/api/playlists")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["playlists"][0]["name"], "Test")

        status, headers, body = self.request("HEAD", "/api/playlists")
        self.assertEqual(status, 405)
        self.assertEqual(headers["Allow"], "GET, PUT")
        self.assertEqual(body, b"")
        self.assertEqual(self.request("PUT", "/api/playlists/extra", body="[]")[0], 404)


class PagesPackTests(unittest.TestCase):
    def test_builds_allowlisted_artifact_and_extension_zip_in_temp_output(self):
        with tempfile.TemporaryDirectory() as temp_root:
            output = Path(temp_root) / "pages-site"
            pack_pages.build(output)

            expected_site = {destination for _, destination in pack_pages.WEB_ASSETS}
            expected_site.update(pack_pages.ROOT_SUPPORT_FILES)
            expected_site.add(pack_pages.ZIP_NAME)
            found_site = {path.relative_to(output).as_posix() for path in output.rglob("*") if path.is_file()}
            self.assertEqual(found_site, expected_site)

            manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            self.assertNotIn("id", manifest)
            self.assertEqual((manifest["start_url"], manifest["scope"]), ("./", "./"))

            with zipfile.ZipFile(output / pack_pages.ZIP_NAME) as archive:
                expected_zip = {destination for _, destination in pack_pages.EXTENSION_ASSETS}
                expected_zip.update(pack_pages.ROOT_SUPPORT_FILES)
                self.assertEqual(set(archive.namelist()), expected_zip)
                self.assertEqual(archive.read("LICENSE"), (ROOT / "LICENSE").read_bytes())

    def test_refuses_nonempty_output_without_overwriting_it(self):
        with tempfile.TemporaryDirectory() as temp_root:
            output = Path(temp_root) / "site"
            output.mkdir()
            sentinel = output / "keep.txt"
            sentinel.write_text("preserve", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "must be empty"):
                pack_pages.build(output)
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "preserve")

    def test_rejects_allowlisted_symlink_even_when_target_is_inside_workspace(self):
        with tempfile.TemporaryDirectory() as temp_root:
            root = Path(temp_root)
            (root / "private.txt").write_text("private", encoding="utf-8")
            try:
                os.symlink(root / "private.txt", root / "public.txt")
            except (OSError, NotImplementedError) as exc:
                self.skipTest(f"symlink creation is unavailable: {exc}")

            with patch.object(pack_pages, "ROOT", root):
                with self.assertRaisesRegex(ValueError, "symlink|invalid"):
                    pack_pages._source_file("public.txt")


if __name__ == "__main__":
    unittest.main()
