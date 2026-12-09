import base64
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts/release'))
import release
import release_objects
from release_objects import Publisher, BUCKETS
from release_state import Checkpoints, release_lock, snapshot
import website
import verify_packages
import struct


class TemporaryCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.state = Checkpoints(self.root / 'state')


class CheckpointTests(TemporaryCase):
    def test_reuses_success_but_rechecks_changed_or_missing_evidence(self):
        output = self.root / 'proof'
        calls = []
        def action():
            calls.append(1)
            output.write_text('passed')
        self.state.run('tests', {'sha': 'a'}, action, [output])
        self.state.run('tests', {'sha': 'a'}, action, [output])
        self.assertEqual(len(calls), 1)
        output.write_text('corrupt')
        self.state.run('tests', {'sha': 'a'}, action, [output])
        output.unlink()
        self.state.run('tests', {'sha': 'b'}, action, [output])
        self.assertEqual(len(calls), 3)

    def test_failure_and_interrupt_are_never_successful_checkpoints(self):
        for failure in (RuntimeError, KeyboardInterrupt):
            with self.assertRaises(failure):
                self.state.run('pending', {}, lambda: (_ for _ in ()).throw(failure()))
            self.assertEqual(self.state.data['steps']['pending']['status'], 'failed')
        calls = []
        self.state.run('pending', {}, lambda: calls.append(1))
        self.assertEqual(calls, [1])

    def test_input_changes_during_a_check_invalidate_the_result(self):
        source = self.root / 'source'
        source.write_text('before')
        with self.assertRaisesRegex(ValueError, 'changed while'):
            self.state.run('test', {'files': snapshot([source])}, lambda: source.write_text('after'))

    def test_corrupt_state_fails_closed(self):
        self.state.path.write_text('{')
        with self.assertRaises(ValueError):
            Checkpoints(self.state.directory)

    def test_process_lock_rejects_competitors_and_is_released(self):
        with release_lock(self.root / 'lock'):
            with self.assertRaises(RuntimeError):
                with release_lock(self.root / 'lock'):
                    pass
        with release_lock(self.root / 'lock'):
            pass

    def test_read_only_probe_failure_invalidates_a_cached_deployment(self):
        calls = []
        self.state.run('deploy', {}, lambda: calls.append(1), validate=lambda _: True)
        self.state.run('deploy', {}, lambda: calls.append(1), validate=lambda _: False)
        self.assertEqual(len(calls), 2)

    def test_expired_checks_are_not_reused(self):
        calls = []
        self.state.run('expiry', {}, lambda: calls.append(1), max_age=0)
        self.state.run('expiry', {}, lambda: calls.append(1), max_age=0)
        self.assertEqual(len(calls), 2)


class ObjectCase(TemporaryCase):
    def setUp(self):
        super().setUp()
        self.storage, self.uploads, self.reads = {}, [], []
        self.fail_bucket = None
        self.file = self.root / 'installer.exe'
        self.file.write_bytes(b'installer')
        self.addCleanup(patch.stopall)
        patch('release_objects.head', self.head).start()
        patch('release_objects.remote_hash', self.read).start()

    def head(self, url):
        if url not in self.storage:
            return None
        data, revision = self.storage[url]
        return {'etag': hashlib.sha256(data).hexdigest(), 'modified': str(revision), 'size': len(data)}

    def read(self, url, size):
        self.reads.append(url)
        data = self.storage[url][0]
        if len(data) != size:
            raise ValueError('truncated')
        return hashlib.sha256(data).hexdigest()

    def upload(self, path, bucket, key):
        if bucket == self.fail_bucket:
            raise RuntimeError('network interrupted')
        url = f'https://{bucket}.cos.ap-shanghai.myqcloud.com/{key}'
        self.uploads.append(url)
        self.storage[url] = (Path(path).read_bytes(), len(self.uploads))


class ObjectTests(ObjectCase):
    def test_second_bucket_failure_resumes_without_reupload_or_redownload_of_first(self):
        publisher = Publisher(self.state, lambda _: {}, self.upload)
        key = 'releases/3.0.22/installer.exe'
        publisher.publish(self.file, BUCKETS[0], key)
        self.fail_bucket = BUCKETS[1]
        with self.assertRaises(RuntimeError):
            publisher.publish(self.file, BUCKETS[1], key)
        self.fail_bucket = None
        publisher.publish(self.file, BUCKETS[0], key)
        publisher.publish(self.file, BUCKETS[1], key)
        self.assertEqual(len(self.uploads), 2)
        self.assertEqual(len(self.reads), 2)

    def test_remote_drift_is_not_hidden_by_a_successful_local_checkpoint(self):
        publisher = Publisher(self.state, lambda _: {}, self.upload)
        key = 'releases/3.0.22/installer.exe'
        receipt = publisher.publish(self.file, BUCKETS[0], key)
        self.storage[receipt['url']] = (b'corrupted', 100)
        with self.assertRaisesRegex(ValueError, 'immutable'):
            publisher.publish(self.file, BUCKETS[0], key)

    def test_missing_public_object_reuploads_and_reverifies(self):
        publisher = Publisher(self.state, lambda _: {}, self.upload)
        receipt = publisher.publish(self.file, BUCKETS[0], 'releases/3.0.22/a.exe')
        del self.storage[receipt['url']]
        publisher.publish(self.file, BUCKETS[0], 'releases/3.0.22/a.exe')
        self.assertEqual(len(self.uploads), 2)
        self.assertEqual(len(self.reads), 2)

    def test_mutable_channel_is_rechecked_instead_of_trusting_old_verification(self):
        publisher = Publisher(self.state, lambda _: {}, self.upload)
        publisher.publish(self.file, BUCKETS[0], 'releases/latest.yml', mutable=True)
        self.file.write_bytes(b'updated')
        publisher.publish(self.file, BUCKETS[0], 'releases/latest.yml', mutable=True)
        self.assertEqual(len(self.uploads), 2)


class PipelineTests(ObjectCase):
    def setUp(self):
        super().setUp()
        self.assets = self.root / 'assets'
        self.assets.mkdir()
        self.version = '3.0.22'
        for name, suffixes in release.MANIFESTS.items():
            entries = []
            for suffix in suffixes:
                path = self.assets / f'One-Work-{self.version}-{suffix}'
                path.write_bytes(b'package')
                entries.append({'url': path.name, 'size': 7,
                                'sha512': base64.b64encode(hashlib.sha512(b'package').digest()).decode()})
                if path.suffix in ('.zip', '.dmg'):
                    path.with_name(path.name + '.blockmap').write_text('blockmap')
            (self.assets / name).write_text(json.dumps({'version': self.version, 'files': entries,
                                                      'path': entries[0]['url'], 'sha512': entries[0]['sha512']}))
        (self.assets / 'release-notes.md').write_text('notes')
        for label in release.LABELS:
            files = {'assets/shared.js': b'js', 'assets/shared.css': b'css'}
            manifest = {'version': self.version, 'label': label,
                        'files': {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}
            with tarfile.open(self.assets / f'remote-ui-{self.version}-{label}.tar.gz', 'w:gz') as archive:
                for name, data in {'manifest.json': json.dumps(manifest).encode(), **files}.items():
                    entry = tarfile.TarInfo(name)
                    entry.size = len(data)
                    archive.addfile(entry, io.BytesIO(data))
        self.events = []
        self.plan = {'schema': 1, 'version': self.version, 'coreVersion': 'v0.1.110', 'assets': str(self.assets),
                     'sources': {name: {'commit': 'a' * 40, 'path': str(self.root)} for name in ('ui', 'core', 'engine', 'website')},
                     'ciRuns': {'coreBuild': 1, 'coreTests': 2, 'client': 3}, 'steps': {}}
        for name in release.PHASES:
            self.plan['steps'][name] = self.step(name)
        self.plan['steps']['artifacts'] = {label: self.step('download-' + label) for label in release.LABELS}
        self.plan['steps']['regression']['testCounts'] = {'files': 1, 'tests': 1, 'skipped': 0}
        self.plan['steps']['regression']['argv'] = [sys.executable, '-c',
            "import pathlib,json;pathlib.Path('regression.json').write_text(json.dumps({'success':True,'numFailedTests':0,'numTotalTests':1,'numPendingTests':0,'testResults':[{}]}))"]
        self.plan['steps']['regression']['outputs'] = ['regression.json']
        patch('release.verify_sources', lambda _: None).start()
        patch('release.verify_ci', lambda _: self.events.append('ci')).start()
        patch('release.guard_versions', lambda _: None).start()
        patch('release.credentials', lambda _: {}).start()
        patch('release.deploy', lambda *args, **kwargs: self.events.append('remote-assets')).start()
        patch('release.Publisher', lambda state, _: Publisher(state, lambda _: {}, self.upload)).start()
        patch('release_objects.read_manifests', lambda directory: [json.loads((directory / n).read_text()) for n in sorted(release.MANIFESTS)]).start()

    def step(self, name):
        return {'argv': [sys.executable, '-c', f"import pathlib;pathlib.Path('{name}.proof').write_text('passed')"],
                'cwd': str(self.root), 'outputs': [name + '.proof'],
                'probeArgv': [sys.executable, '-c', 'pass']}

    def test_end_to_end_resume_completes_all_44_objects_without_repeating_successful_checks(self):
        runner = release.Release(self.plan, self.state.directory)
        self.fail_bucket = BUCKETS[1]
        with self.assertRaises(RuntimeError):
            runner.run()
        first_regression = (self.root / 'regression.json').stat().st_mtime_ns
        self.assertEqual(len(self.uploads), 1)
        self.fail_bucket = None
        runner.run()
        report = json.loads((self.state.directory / 'report.json').read_text())
        self.assertEqual((self.root / 'regression.json').stat().st_mtime_ns, first_regression)
        self.assertEqual(len(report['objects']), 44)
        self.assertEqual(len(self.uploads), 44)
        runner.run()
        self.assertEqual(len(self.uploads), 44)
        self.assertEqual(len(self.reads), 44)
        self.assertEqual(self.events.count('ci'), 3)

    def test_failed_package_gate_prevents_every_upload_and_manifest_promotion(self):
        self.plan['steps']['packageVerification']['argv'] = [sys.executable, '-c', 'raise RuntimeError()']
        with self.assertRaises(RuntimeError):
            release.Release(self.plan, self.state.directory).run()
        self.assertEqual(self.uploads, [])

    def test_missing_platform_or_hash_mismatch_blocks_the_complete_release(self):
        path = self.assets / 'One-Work-3.0.22-linux-amd64.deb'
        path.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            release.inventory(self.assets, self.version)
        (self.assets / 'latest-linux.yml').unlink()
        with self.assertRaisesRegex(ValueError, 'five'):
            release.inventory(self.assets, self.version)

    def test_empty_or_incomplete_plan_cannot_omit_mandatory_checks(self):
        for key in ('regression', 'packageVerification', 'websiteVerification'):
            plan = json.loads(json.dumps(self.plan))
            del plan['steps'][key]
            path = self.root / 'plan.json'
            path.write_text(json.dumps(plan))
            with self.assertRaisesRegex(ValueError, 'mandatory'):
                release.load_plan(path)

    def test_regression_count_mismatch_stops_before_any_publication(self):
        self.plan['steps']['regression']['testCounts']['tests'] = 2
        with self.assertRaisesRegex(ValueError, 'counts'):
            release.Release(self.plan, self.state.directory).run()
        self.assertEqual(self.uploads, [])

    def test_cache_input_change_reruns_the_affected_check(self):
        runner = release.Release(self.plan, self.state.directory)
        runner.phase('preflight')
        original = runner.state.data['steps']['phase:preflight']['key']
        self.plan['sources']['core']['commit'] = 'b' * 40
        runner.phase('preflight')
        self.assertNotEqual(original, runner.state.data['steps']['phase:preflight']['key'])

    def test_secrets_in_command_output_are_redacted_and_not_stored_in_checkpoints(self):
        self.plan['steps']['preflight']['argv'] = [sys.executable, '-c', "import os;print(os.environ['TEST_API_KEY'])"]
        self.plan['steps']['preflight']['outputs'] = [str(self.state.directory / 'preflight.log')]
        with patch.dict('os.environ', {'TEST_API_KEY': 'private-test-key-1234'}):
            release.Release(self.plan, self.state.directory).phase('preflight')
        self.assertNotIn('private-test-key-1234', (self.state.directory / 'preflight.log').read_text())
        self.assertNotIn('private-test-key-1234', self.state.path.read_text())

    def test_check_only_never_uploads_or_promotes_channels(self):
        release.Release(self.plan, self.state.directory).run(checks_only=True)
        self.assertEqual(self.uploads, [])
        self.assertEqual(json.loads((self.state.directory / 'report.json').read_text())['status'], 'checks-passed')

    def test_timeout_stops_the_owned_process_and_keeps_the_phase_failed(self):
        self.plan['steps']['preflight']['timeout'] = 0.1
        self.plan['steps']['preflight']['argv'] = [sys.executable, '-c', 'import time;time.sleep(5)']
        runner = release.Release(self.plan, self.state.directory)
        with self.assertRaises(subprocess.TimeoutExpired):
            runner.phase('preflight')
        proof = runner.state.data['steps']['phase:preflight']
        self.assertEqual(proof['status'], 'failed')
        self.assertFalse(release.process_exists(proof['childPid']))

    def test_a_successful_fresh_website_probe_is_not_executed_twice_in_one_resume(self):
        verification = self.plan['steps']['websiteVerification']['argv']
        self.plan['steps']['websiteDeploy']['probeArgv'] = verification
        runner = release.Release(self.plan, self.state.directory)
        checks = []
        original = release.run_phase
        def execute(argv, *args):
            if argv == verification:
                checks.append(1)
            return original(argv, *args)
        with patch('release.run_phase', execute):
            runner.phase('websiteDeploy')
            runner.phase('websiteVerification')
            runner.fresh_commands = {}
            runner.phase('websiteDeploy')
            runner.phase('websiteVerification')
        self.assertEqual(len(checks), 1)


class PolicyTests(TemporaryCase):
    def test_a_preflight_bypass_cannot_turn_into_a_successful_release(self):
        with patch.dict('os.environ', {'DREAM_SKIP_PREFLIGHT': '1'}):
            with self.assertRaisesRegex(ValueError, 'bypass'):
                release.verify_sources({})

    def test_a_newer_channel_blocks_a_stale_resume_before_any_promotion(self):
        calls = []
        def response(url, timeout):
            calls.append(url)
            version = '3.0.23' if len(calls) == 10 else '3.0.21'
            return io.BytesIO(('version: ' + version).encode())
        with patch('release.urllib.request.urlopen', response):
            with self.assertRaisesRegex(ValueError, 'newer release'):
                release.guard_versions('3.0.22')
        self.assertEqual(len(calls), 10)

    def test_ci_requires_exact_source_and_every_platform_and_security_gate(self):
        plan = {'sources': {key: {'commit': 'a' * 40} for key in ('core', 'ui')},
                'coreVersion': 'v0.1.110', 'ciRuns': {'coreBuild': 1, 'coreTests': 2, 'client': 3}}
        jobs = {1: ['x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin',
                    'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-gnu'],
                2: ['Test', 'Enterprise edition', 'Clippy', 'Format', 'Migration Immutability', 'Security Audit'],
                3: ['Code Quality', 'windows-x64', 'macos-arm64', 'macos-x64', 'linux-arm64', 'linux-x64']}
        bad = None
        wrong_sha = False
        def command(argv):
            if argv[1] == 'release':
                assets = ['dreamcore-checksums.txt'] + ['dreamcore-v0.1.110-' + name + ('.zip' if 'windows' in name else '.tar.gz') for name in jobs[1]]
                return json.dumps({'isDraft': False, 'isPrerelease': False, 'assets': [{'name': name} for name in assets]})
            selected = jobs[int(argv[3])]
            return json.dumps({'headSha': ('b' if wrong_sha else 'a') * 40, 'status': 'completed', 'conclusion': 'success',
                               'jobs': [{'name': name, 'conclusion': 'skipped' if name == bad else 'success'} for name in selected]})
        with patch('release.command', command):
            release.verify_ci(plan)
            bad = 'Security Audit'
            with self.assertRaisesRegex(ValueError, 'coverage'):
                release.verify_ci(plan)
            bad, wrong_sha = None, True
            with self.assertRaisesRegex(ValueError, 'exact source'):
                release.verify_ci(plan)

    def test_website_resume_does_not_redeploy_the_already_verified_node(self):
        site = self.root / 'site'
        dist = site / 'dist'
        dist.mkdir(parents=True)
        (dist / 'index.html').write_text('website')
        plan = {'version': '3.0.22', 'sources': {'website': {'path': str(site)}},
                'website': {'targets': [{'address': '43.163.105.71', 'ssh': 'primary'},
                                        {'address': '62.234.93.202', 'ssh': 'secondary'}],
                            'domains': ['1work.vip', 'work.1oneclaw.com']}}
        attempts = []
        broken = True
        def transfer(target, *args):
            attempts.append(target['address'])
            if broken and target['address'] == '62.234.93.202':
                raise RuntimeError('second node offline')
        with patch('website.validate_pins'), patch('website.verify', return_value=[{'verified': True}]), patch('website._deploy_target', transfer):
            with self.assertRaises(RuntimeError):
                website.deploy(plan, self.root)
            broken = False
            website.deploy(plan, self.root)
        self.assertEqual(attempts.count('43.163.105.71'), 1)
        self.assertEqual(attempts.count('62.234.93.202'), 2)

    def test_website_install_guards_the_resolved_product_root_before_deleting_anything(self):
        commands = []
        website._install(commands.append, '/opt/data/verified.tar.gz', '3.0.22')
        self.assertLess(commands[0].index('test "$(readlink -f'), commands[0].index('-exec rm -rf'))
        self.assertIn('tar -czf /opt/data/onework-site-before-', commands[0])

    def test_windows_signature_tool_gets_its_own_module_environment_and_fails_closed(self):
        with patch.dict('os.environ', {'PSModulePath': 'incompatible-module-path'}), patch('verify_packages.subprocess.run') as run:
            run.return_value = SimpleNamespace(returncode=0)
            verify_packages.signature('installer.exe', 'expected publisher')
            self.assertNotIn('PSModulePath', run.call_args.kwargs['env'])
            run.return_value = SimpleNamespace(returncode=3)
            with self.assertRaisesRegex(RuntimeError, 'tool could not run'):
                verify_packages.signature('installer.exe', 'expected publisher')
            run.return_value = SimpleNamespace(returncode=1)
            with self.assertRaisesRegex(ValueError, 'Invalid Windows signature'):
                verify_packages.signature('installer.exe', 'expected publisher')

    def test_website_pin_validation_rejects_an_old_global_release_version(self):
        plan = {'version': '3.0.22', 'sources': {'website': {'path': str(self.root)}}}
        with patch('website.subprocess.check_output', return_value=json.dumps({'version': '3.0.21', 'downloads': {}})):
            with self.assertRaisesRegex(ValueError, 'release version'):
                website.validate_pins(plan)

    def test_pe_signature_normalization_does_not_hide_compiled_code_changes(self):
        original = bytearray(512)
        struct.pack_into('<I', original, 0x3c, 128)
        original[128:132] = b'PE\0\0'
        struct.pack_into('<H', original, 152, 0x20b)
        signed = bytearray(original) + b'certificate'
        struct.pack_into('<I', signed, 216, 1234)
        struct.pack_into('<II', signed, 296, 512, 11)
        self.assertEqual(verify_packages.normalized_pe(signed, 512), verify_packages.normalized_pe(original, 512))
        signed[500] = 1
        self.assertNotEqual(verify_packages.normalized_pe(signed, 512), verify_packages.normalized_pe(original, 512))


if __name__ == '__main__':
    unittest.main()
