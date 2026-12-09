import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/release'))
from install_tunnel_assets import install, validate_archive, verify
import tunnel_assets
from tunnel_assets import deploy


class AssetsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def archive(self, version='3.0.20', files=None, label='win32-x64'):
        files = files or {'assets/new-hash.js': b'new JS', 'assets/new-hash.css': b'CSS', 'assets/unprobed.txt': b'resource'}
        manifest = {'version': version, 'label': label,
                    'files': {p: hashlib.sha256(data).hexdigest() for p, data in files.items()}}
        output = self.root / ('remote-ui-' + version + '-' + label + '.tar.gz')
        with tarfile.open(output, 'w:gz') as archive:
            for name, data in {'manifest.json': json.dumps(manifest).encode(), **files}.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        return output

    def test_checksum_rejects_modified_payload(self):
        archive = self.archive()
        manifest, _ = validate_archive(archive)
        self.assertIn('assets/new-hash.js', manifest['files'])
        with tarfile.open(archive, 'r:gz') as tar:
            entries = {item.name: tar.extractfile(item).read() for item in tar}
        entries['assets/new-hash.js'] = b'corrupted'
        with tarfile.open(archive, 'w:gz') as tar:
            for name, data in entries.items():
                item = tarfile.TarInfo(name)
                item.size = len(data)
                tar.addfile(item, io.BytesIO(data))
        with self.assertRaisesRegex(ValueError, 'checksum'):
            validate_archive(archive)

    def test_rejects_path_traversal(self):
        with self.assertRaisesRegex(ValueError, 'Invalid archive'):
            validate_archive(self.archive(files={'assets/../../escape.js': b'bad'}))

    def test_missing_archive_blocks_publishing(self):
        with self.assertRaisesRegex(ValueError, 'Missing packaged'):
            deploy(self.root, '3.0.20', True)

    def test_different_updater_version_is_rejected(self):
        self.archive()
        with self.assertRaisesRegex(ValueError, 'version differs'):
            deploy(self.root, '3.0.21', True)

    def test_read_only_verify_catches_missing_changed_and_unsafe_files(self):
        manifest, files = validate_archive(self.archive())
        for name, data in files.items():
            target = self.root / 'shared' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        verify(manifest, self.root)
        (self.root / 'shared/assets/new-hash.js').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'missing or changed'):
            verify(manifest, self.root)
        (self.root / 'shared/assets/new-hash.js').unlink()
        with self.assertRaisesRegex(ValueError, 'missing or changed'):
            verify(manifest, self.root)
        with self.assertRaisesRegex(ValueError, 'path/hash'):
            verify({'version': '3.0.20', 'files': {'assets/../../escape': '0' * 64}}, self.root)

    def fake_transport(self):
        self.storage = {}
        self.transfers = []
        self.fail_install = None
        def run(argv, **kwargs):
            if argv[0] == 'curl':
                host = argv[-2].split(':')[-1]
                name = argv[-1].split('.vip/', 1)[1]
                return SimpleNamespace(returncode=0, stdout=self.storage[host][name])
            host, action = argv[-2].replace('root@', '', 1), argv[-1]
            stored = self.storage.setdefault(host, {})
            if action == 'verify':
                expected = json.loads(kwargs['input'])['files']
                okay = all(name in stored and hashlib.sha256(stored[name]).hexdigest() == digest
                           for name, digest in expected.items())
                proof = {'schema': 1, 'version': '3.0.20',
                         'filesDigest': hashlib.sha256(json.dumps(expected, sort_keys=True, separators=(',', ':')).encode()).hexdigest(),
                         'receiverSha256': hashlib.sha256(Path(sys.modules['install_tunnel_assets'].__file__).read_bytes()).hexdigest()}
                return SimpleNamespace(returncode=0 if okay else 1, stdout=json.dumps(proof).encode())
            path = Path(kwargs['stdin'].name)
            manifest, files = validate_archive(path)
            if action == 'install' and self.fail_install == host:
                raise RuntimeError('connection lost')
            self.transfers.append((action, host, path.name))
            if action == 'install':
                stored.update(files)
            return SimpleNamespace(returncode=0, stdout=b'')
        return run

    def five_bundles(self):
        for label in ('win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'):
            self.archive(label=label)

    def test_five_manifests_share_one_deployment_but_verify_all_stored_bytes(self):
        self.five_bundles()
        with patch('tunnel_assets.subprocess.run', self.fake_transport()):
            for _ in range(5):
                deploy(self.root, '3.0.20', state_directory=self.root / 'state')
        self.assertEqual(len(self.transfers), 4)

    def test_resume_restores_missing_remote_files_instead_of_trusting_local_success(self):
        self.five_bundles()
        with patch('tunnel_assets.subprocess.run', self.fake_transport()):
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
            del self.storage[tunnel_assets.HOSTS[0]]['assets/unprobed.txt']
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
        installs = [call for call in self.transfers if call[0] == 'install']
        self.assertEqual(len(installs), 3)

    def test_partial_install_resumes_without_redeploying_the_completed_host(self):
        self.five_bundles()
        with patch('tunnel_assets.subprocess.run', self.fake_transport()):
            self.fail_install = tunnel_assets.HOSTS[1]
            with self.assertRaisesRegex(RuntimeError, 'connection lost'):
                deploy(self.root, '3.0.20', state_directory=self.root / 'state')
            self.fail_install = None
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
        completed = [call for call in self.transfers if call[:2] == ('install', tunnel_assets.HOSTS[0])]
        self.assertEqual(len(completed), 1)

    def test_changing_targets_invalidates_the_deployment_receipt(self):
        self.five_bundles()
        with patch('tunnel_assets.subprocess.run', self.fake_transport()):
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
            with patch('tunnel_assets.HOSTS', ('192.0.2.1', '192.0.2.2')):
                deploy(self.root, '3.0.20', state_directory=self.root / 'state')
        self.assertEqual(len(self.transfers), 8)

    def test_old_receiver_without_read_only_verify_falls_back_to_full_install_checks(self):
        self.five_bundles()
        transport = self.fake_transport()
        def old_receiver(argv, **kwargs):
            if argv[-1] == 'verify':
                return SimpleNamespace(returncode=1, stdout=b'')
            return transport(argv, **kwargs)
        with patch('tunnel_assets.subprocess.run', old_receiver):
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
            deploy(self.root, '3.0.20', state_directory=self.root / 'state')
        self.assertEqual(len([call for call in self.transfers if call[0] == 'install']), 4)

    def test_existing_complete_assets_can_be_adopted_without_any_archive_transfer(self):
        self.five_bundles()
        with patch('tunnel_assets.subprocess.run', self.fake_transport()):
            deploy(self.root, '3.0.20', state_directory=self.root / 'first-state')
            deploy(self.root, '3.0.20', state_directory=self.root / 'new-state')
        self.assertEqual(len(self.transfers), 4)

    def test_success_exit_without_the_matching_receiver_proof_cannot_reuse_a_batch(self):
        self.five_bundles()
        for field, value in (('schema', True), ('version', '3.0.19'),
                             ('receiverSha256', '0' * 64), ('filesDigest', '0' * 64)):
            with self.subTest(field=field):
                transport = self.fake_transport()
                directory = self.root / ('proof-state-' + field)
                with patch('tunnel_assets.subprocess.run', transport):
                    deploy(self.root, '3.0.20', state_directory=directory)
                def wrong_proof(argv, **kwargs):
                    result = transport(argv, **kwargs)
                    if argv[-1] == 'verify' and result.returncode == 0:
                        proof = json.loads(result.stdout)
                        proof[field] = value
                        result.stdout = json.dumps(proof).encode()
                    return result
                with patch('tunnel_assets.subprocess.run', wrong_proof):
                    deploy(self.root, '3.0.20', state_directory=directory)
                self.assertEqual(len([call for call in self.transfers if call[0] == 'install']), 4)

    @unittest.skipUnless(sys.platform != 'win32', 'Production installer uses Linux flock')
    def test_upgrade_and_retry_keep_old_assets(self):
        storage = self.root / 'storage'
        old = self.archive('3.0.19', {'assets/old-hash.js': b'old JS', 'assets/old-hash.css': b'old CSS'})
        install(old, storage)
        new = self.archive()
        install(new, storage)
        install(new, storage)
        self.assertEqual((storage / 'shared/assets/old-hash.js').read_bytes(), b'old JS')
        self.assertEqual((storage / 'shared/assets/new-hash.js').read_bytes(), b'new JS')

    @unittest.skipUnless(sys.platform != 'win32', 'Production installer uses Linux flock')
    def test_collision_cannot_overwrite_existing_release(self):
        storage = self.root / 'storage'
        install(self.archive(), storage)
        clash = self.archive('3.0.21', {'assets/new-hash.js': b'different', 'assets/new.css': b'CSS'})
        with self.assertRaisesRegex(ValueError, 'immutable'):
            install(clash, storage)
        self.assertEqual((storage / 'shared/assets/new-hash.js').read_bytes(), b'new JS')

    @unittest.skipUnless(sys.platform != 'win32', 'Production installer uses Linux flock')
    def test_forced_same_version_publish_retains_both_sets_of_hashes(self):
        storage = self.root / 'storage'
        install(self.archive(), storage)
        install(self.archive(files={'assets/rebuilt-hash.js': b'rebuilt', 'assets/rebuilt-hash.css': b'CSS'}), storage)
        self.assertEqual(len(list((storage / 'releases').glob('*.json'))), 2)
        self.assertTrue((storage / 'shared/assets/new-hash.js').exists())


if __name__ == '__main__':
    unittest.main()
