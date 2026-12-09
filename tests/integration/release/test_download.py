import hashlib
import http.server
from pathlib import Path
import socketserver
import sys
import tempfile
import threading
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts/release'))
from download_artifact import download_parts, extract


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = b'0123456789' * 1000
        self.requests = []
        self.mode = 'range'
        owner = self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                if owner.mode == 'range-error':
                    self.send_error(416)
                    return
                raw = self.headers['Range'].removeprefix('bytes=')
                start, end = map(int, raw.split('-'))
                owner.requests.append((start, end))
                self.send_response(200 if owner.mode == 'ignored' else 206)
                actual_start = start + 1 if owner.mode == 'bad-range' else start
                self.send_header('Content-Range', f'bytes {actual_start}-{end}/{len(owner.data)}')
                self.end_headers()
                self.wfile.write(owner.data[start:(start + end) // 2] if owner.mode == 'truncated' else owner.data[start:end + 1])
        class Server(socketserver.ThreadingTCPServer):
            allow_reuse_address = True
        self.server = Server(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/artifact'

    def test_resumes_only_the_missing_exact_range_and_then_reuses_verified_archive(self):
        cache = self.root / 'cache'
        cache.mkdir()
        (cache / '2-0.part').write_bytes(self.data[:5000])
        (cache / '2-1.part').write_bytes(self.data[5000:6000])
        digest = hashlib.sha256(self.data).hexdigest()
        archive = download_parts(self.url, cache, len(self.data), digest, workers=2)
        self.assertEqual(self.requests, [(6000, 9999)])
        self.assertEqual(archive.read_bytes(), self.data)
        download_parts(self.url, cache, len(self.data), digest, workers=2)
        self.assertEqual(len(self.requests), 1)

    def test_a_server_ignoring_range_is_never_appended_to_the_prefix(self):
        self.mode = 'ignored'
        cache = self.root / 'cache'
        cache.mkdir()
        (cache / '1-0.part').write_bytes(b'012')
        with self.assertRaisesRegex(ValueError, 'range'):
            download_parts(self.url, cache, len(self.data), hashlib.sha256(self.data).hexdigest(), workers=1)
        self.assertEqual((cache / '1-0.part').read_bytes(), b'012')

    def test_corrupt_complete_parts_cannot_become_a_verified_artifact(self):
        cache = self.root / 'cache'
        cache.mkdir()
        (cache / '1-0.part').write_bytes(b'X' * len(self.data))
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            download_parts(self.url, cache, len(self.data), hashlib.sha256(self.data).hexdigest(), workers=1)
        self.assertFalse((cache / 'artifact.zip').exists())
        self.assertFalse((cache / '1-0.part').exists())

    def test_wrong_content_range_is_not_accepted_even_with_a_206_response(self):
        self.mode = 'bad-range'
        with self.assertRaisesRegex(ValueError, 'exact artifact range'):
            download_parts(self.url, self.root / 'cache', len(self.data), hashlib.sha256(self.data).hexdigest(), workers=1)

    def test_416_error_body_is_not_appended_to_a_partial_artifact(self):
        self.mode = 'range-error'
        cache = self.root / 'cache'
        cache.mkdir()
        (cache / '1-0.part').write_bytes(b'012')
        with self.assertRaisesRegex(RuntimeError, 'transport failed'):
            download_parts(self.url, cache, len(self.data), hashlib.sha256(self.data).hexdigest(), workers=1)
        self.assertEqual((cache / '1-0.part').read_bytes(), b'012')

    def test_interrupted_download_retains_only_a_verified_prefix_and_resumes(self):
        self.mode = 'truncated'
        cache = self.root / 'cache'
        digest = hashlib.sha256(self.data).hexdigest()
        with self.assertRaisesRegex(ValueError, 'Interrupted'):
            download_parts(self.url, cache, len(self.data), digest, workers=1)
        prefix = (cache / '1-0.part').stat().st_size
        self.mode = 'range'
        self.assertEqual(download_parts(self.url, cache, len(self.data), digest, workers=1).read_bytes(), self.data)
        self.assertEqual(self.requests[-1], (prefix, len(self.data) - 1))

    def test_zip_traversal_and_duplicate_paths_are_rejected_before_replacing_output(self):
        cache = self.root / 'cache'
        cache.mkdir()
        output = self.root / 'output'
        output.mkdir()
        (output / 'keep').write_text('previous verified contents')
        for names in (['../escape'], ['same', 'SAME']):
            archive = self.root / 'test.zip'
            with zipfile.ZipFile(archive, 'w') as bundle:
                for name in names:
                    bundle.writestr(name, b'bad')
            with self.assertRaisesRegex(ValueError, 'Unsafe'):
                extract(archive, output, cache)
            self.assertTrue((output / 'keep').exists())

    def test_verified_extraction_replaces_the_whole_tree_and_keeps_a_backup(self):
        cache = self.root / 'cache'
        cache.mkdir()
        output = self.root / 'output'
        output.mkdir()
        (output / 'stale').write_text('old')
        archive = self.root / 'test.zip'
        with zipfile.ZipFile(archive, 'w') as bundle:
            bundle.writestr('new.txt', b'new')
        extract(archive, output, cache)
        self.assertEqual((output / 'new.txt').read_bytes(), b'new')
        self.assertFalse((output / 'stale').exists())
        self.assertEqual(len(list(cache.glob('previous-extracted-*'))), 1)
        self.assertEqual(len(list(self.root.glob('output.previous-*'))), 0)


if __name__ == '__main__':
    unittest.main()
