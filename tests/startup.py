#!/usr/bin/env python3
"""First-run behaviour: configuration file, key generation and Console lookup."""
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = str(Path(sys.argv[1]).resolve())
KEY = 'startup-test-key-123456'


class Models(BaseHTTPRequestHandler):
    def log_message(self, *_): pass

    def do_GET(self):
        allowed = self.headers.get('Authorization') in (None, 'Bearer good')
        body = json.dumps({'data': [{'id': 'a'}, {'id': 'org/qwen3:4b'}]} if self.path == '/v1/models' else {'data': []}).encode()
        self.send_response(200 if allowed else 401)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class Startup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / 'home'
        self.home.mkdir()
        self.config = self.home / '.config/yag/yag.env'
        self.backend = ThreadingHTTPServer(('127.0.0.1', 0), Models)
        threading.Thread(target=self.backend.serve_forever, daemon=True).start()
        self.addCleanup(self.backend.server_close)
        self.addCleanup(self.backend.shutdown)
        self.upstream = 'http://127.0.0.1:%d/v1' % self.backend.server_port

    def run_yag(self, *args, binary=HOST, **env):
        return subprocess.run([binary, *args], cwd=self.root, capture_output=True, text=True, timeout=10,
                              env={'PATH': os.defpath, 'HOME': str(self.home), **env})

    def write(self, text, mode=0o600):
        self.config.parent.mkdir(parents=True, exist_ok=True)
        self.config.write_text(text)
        self.config.chmod(mode)

    def serve(self, *args, binary=HOST, port, **env):
        process = subprocess.Popen([binary, *args], cwd=self.root, stderr=subprocess.PIPE, text=True,
                                   env={'PATH': os.defpath, 'HOME': str(self.home), **env})
        self.addCleanup(process.stderr.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.terminate)
        for _ in range(100):
            try:
                socket.create_connection(('127.0.0.1', port), .2).close()
                return process
            except OSError:
                if process.poll() is not None:
                    self.fail(process.stderr.read())
                time.sleep(.05)
        self.fail('gateway did not start')

    def get(self, port, path, key=KEY):
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        connection.request('GET', path, headers={'Authorization': 'Bearer ' + key})
        response = connection.getresponse()
        body = response.read()
        connection.close()
        return response.status, body

    def test_information_options(self):
        self.assertRegex(self.run_yag('--version').stdout, r'^yag \d+\.\d+\.\d+\S*\n$')
        self.assertIn('yag init', self.run_yag('--help').stdout)
        for args in (['--unknown'], ['--config'], ['--upstream', 'http://x/v1'], ['serve']):
            with self.subTest(args=args):
                self.assertEqual(self.run_yag(*args).returncode, 2)

    def test_missing_key_points_to_init(self):
        result = self.run_yag()
        self.assertEqual(result.returncode, 1)
        self.assertIn('yag init', result.stderr)

    def test_init_creates_private_random_configuration(self):
        result = self.run_yag('init', '--upstream', self.upstream)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(stat.S_IMODE(self.config.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.config.parent.stat().st_mode), 0o700)
        text = self.config.read_text()
        key = next(line for line in text.splitlines() if line.startswith('YAG_API_KEY='))[12:]
        self.assertRegex(key, r'^[0-9a-f]{64}$')
        self.assertNotIn(key, result.stdout + result.stderr)
        self.assertIn('YAG_UPSTREAM_URL=' + self.upstream, text)
        again = self.run_yag('init', '--upstream', self.upstream)
        self.assertEqual(again.returncode, 1)
        self.assertEqual(self.config.read_text(), text)

    def test_init_rejects_bad_backend(self):
        for url in ('ftp://x/v1', 'http://x/v1/', 'http://x/v1\nYAG_BIND=0.0.0.0', "http://x/v1'"):
            with self.subTest(url=url):
                self.assertEqual(self.run_yag('init', '--upstream', url).returncode, 1)
                self.assertFalse(self.config.exists())

    def test_generated_file_starts_the_gateway(self):
        self.assertEqual(self.run_yag('init', '--upstream', self.upstream).returncode, 0)
        port = free_port()
        self.serve(port=port, YAG_PORT=str(port))
        key = self.config.read_text().split('YAG_API_KEY=')[1].split('\n')[0]
        status, body = self.get(port, '/api/status', key)
        self.assertEqual(status, 200)
        self.assertRegex(json.loads(body)['version'], r'^\d+\.\d+\.\d+')
        self.assertEqual(len(json.loads(self.get(port, '/v1/models', key)[1])['data']), 2)
        # The Console can manage clients and providers without further setup.
        state = self.config.parent / 'state'
        self.assertEqual(stat.S_IMODE(state.stat().st_mode), 0o700)
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        connection.request('POST', '/api/admin/clients', json.dumps({'name': 'Laptop', 'scope': 'inference'}),
                           {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        response = connection.getresponse()
        created = response.read()
        connection.close()
        self.assertIn(response.status, (200, 201), created)
        self.assertTrue((state / 'clients.json').is_file())
        self.assertTrue(json.loads(self.get(port, '/api/admin/providers', key)[1])['editable'])

    def test_ollama_administration_follows_the_backend(self):
        for url, expected in (('http://127.0.0.1:11434/v1', True), ('http://127.0.0.1:8000/v1', False),
                              ('http://192.168.1.60:11434/v1', True), ('https://api.example.com/v1', False)):
            with self.subTest(url=url):
                self.assertEqual(self.run_yag('init', '--upstream', url).returncode, 0)
                self.assertEqual('\nYAG_OLLAMA_ADMIN_URL=' + url[:-3] + '\n' in self.config.read_text(), expected)
                self.config.unlink()

    def test_init_accepts_a_relative_path_with_spaces(self):
        self.assertEqual(self.run_yag('init', '--upstream', self.upstream, '--config', 'my dir/yag.env').returncode, 0)
        port = free_port()
        self.serve('--config', 'my dir/yag.env', port=port, YAG_PORT=str(port))
        self.assertTrue((self.root / 'my dir/state').is_dir())

    def test_environment_takes_precedence(self):
        port = free_port()
        self.write('# comment\n\nexport YAG_API_KEY="%s"\nYAG_UPSTREAM_URL=\'%s\'\nYAG_PORT=1\n' % (KEY, self.upstream))
        self.serve(port=port, YAG_PORT=str(port))
        self.assertEqual(self.get(port, '/v1/models')[0], 200)

    def test_personal_file_never_leaks_into_a_managed_service(self):
        self.write('YAG_API_KEY=%s\nYAG_TIMEOUT=invalid\n' % KEY)
        port = free_port()
        self.serve(port=port, YAG_PORT=str(port), YAG_API_KEY=KEY, YAG_UPSTREAM_URL=self.upstream)
        self.assertIn('YAG_TIMEOUT', self.run_yag(YAG_API_KEY=KEY, YAG_CONFIG=str(self.config)).stderr)

    def test_unsafe_or_malformed_files_are_refused(self):
        self.write('YAG_API_KEY=%s\n' % KEY, 0o644)
        self.assertIn('chmod 600', self.run_yag().stderr)
        for line in ('PATH=/tmp', 'YAG_API_KEY', 'YAG_X Y=1', 'LD_PRELOAD=secretvalue'):
            with self.subTest(line=line):
                self.write('YAG_API_KEY=%s\n%s\n' % (KEY, line))
                result = self.run_yag()
                self.assertEqual(result.returncode, 1)
                self.assertIn('yag.env:2', result.stderr)
                self.assertNotIn('secretvalue', result.stderr)

    def test_encoded_model_identifiers_are_decoded(self):
        # SDKs encode the ':' and '/' that Ollama and Hugging Face names contain.
        port = free_port()
        self.serve(port=port, YAG_PORT=str(port), YAG_API_KEY=KEY, YAG_UPSTREAM_URL=self.upstream)
        status, body = self.get(port, '/v1/models/org%2Fqwen3%3a4b')
        self.assertEqual((status, json.loads(body)['id']), (200, 'org/qwen3:4b'))
        self.assertEqual(self.get(port, '/v1/models/org/qwen3:4b')[0], 200)
        for bad in ('org%2', 'org%zz', 'a%00', '%'):
            with self.subTest(bad=bad):
                self.assertEqual(self.get(port, '/v1/models/' + bad)[0], 404)

    def test_check_reports_backend_state(self):
        good = self.run_yag('--check', YAG_API_KEY=KEY, YAG_UPSTREAM_URL=self.upstream)
        self.assertEqual(good.returncode, 0, good.stdout)
        self.assertIn('2 models', good.stdout)
        self.assertNotIn(KEY, good.stdout + good.stderr)
        denied = self.run_yag('--check', YAG_API_KEY=KEY, YAG_UPSTREAM_URL=self.upstream, YAG_UPSTREAM_KEY='bad')
        self.assertEqual(denied.returncode, 1)
        self.assertIn('YAG_UPSTREAM_KEY', denied.stdout)
        empty = self.run_yag('--check', YAG_API_KEY=KEY, YAG_UPSTREAM_URL=self.upstream[:-3] + '/empty')
        self.assertEqual(empty.returncode, 1)
        self.assertIn('Install a model', empty.stdout)
        gone = self.run_yag('--check', YAG_API_KEY=KEY, YAG_UPSTREAM_URL='http://127.0.0.1:%d/v1' % free_port())
        self.assertEqual(gone.returncode, 1)
        self.assertIn('unreachable', gone.stdout)

    def test_console_is_found_next_to_the_executable(self):
        for binary, console in (('app/yag', 'app/console/dist'), ('usr/bin/yag', 'usr/share/yag/console/dist')):
            with self.subTest(binary=binary):
                target = self.root / binary
                target.parent.mkdir(parents=True)
                shutil.copy2(HOST, target)
                (self.root / console).mkdir(parents=True)
                (self.root / console / 'index.html').write_text('installed console')
                port = free_port()
                self.serve(binary=str(target), port=port, YAG_PORT=str(port), YAG_API_KEY=KEY)
                self.assertEqual(self.get(port, '/'), (200, b'installed console'))


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0]])
