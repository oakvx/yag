#!/usr/bin/env python3
"""Operator-declared capabilities can reject known unsupported features."""
import datetime
import hashlib
import json
from pathlib import Path
import tempfile
from release_gate_test import valid_report
import os
import socket
import subprocess
import sys
import threading
import time
import unittest
from integration import Backend, KEY, UPKEY, MockServer, request

class CapabilityPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend=MockServer(('127.0.0.1',0),Backend)
        threading.Thread(target=cls.backend.serve_forever,daemon=True).start()
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            cls.port=s.getsockname()[1]
        model = 'reviewed-only'
        fingerprint = hashlib.sha256(model.encode()).hexdigest()
        report = dict(valid_report(), model_id_sha256=fingerprint,
                      measured_at_utc=datetime.datetime.now(datetime.timezone.utc).isoformat())
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / f"{report['gateway_commit']}-{fingerprint}-{report['ollama_manifest_sha256']}.json"
            path.write_text(json.dumps(report), encoding='utf-8')
            script = Path(__file__).resolve().parents[1] / 'scripts' / 'model_capability_lookup.py'
            result = subprocess.run([sys.executable, str(script), '--directory', temp,
                                     '--model', model, '--commit', report['gateway_commit'],
                                     '--manifest', report['ollama_manifest_sha256'], '--host-record'],
                                    check=True, capture_output=True, text=True)
            reviewed = json.loads(result.stdout)
        env=dict(os.environ,YAG_BIND='127.0.0.1',YAG_PORT=str(cls.port),
            YAG_API_KEY=KEY,YAG_UPSTREAM_KEY=UPKEY,YAG_TIMEOUT='3',
            YAG_UPSTREAM_URL=f'http://127.0.0.1:{cls.backend.server_port}/v1',
            YAG_MODEL_CAPABILITIES=json.dumps([
                {'model':'response-echo','features':[]},
                {'model':'response-tools','features':['function_tools']},
                {'model':'response-stream','features':['streaming']}]),
            YAG_REVIEWED_MODEL_RUNS=json.dumps([
                reviewed,
                {'model':'expired','gateway_commit':'a'*40,
                 'ollama_manifest_sha256':'c'*64,'measured_at_unix':1}]),
            YAG_ENFORCE_MODEL_CAPABILITIES='1',
            NO_PROXY='127.0.0.1,localhost')
        cls.proc=subprocess.Popen([sys.argv[1]],env=env,
            stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        for _ in range(100):
            if cls.proc.poll() is not None:
                raise RuntimeError(cls.proc.stderr.read().decode())
            try:
                if request(cls.port,'GET','/health',key=None)[0]==200:break
            except OSError:time.sleep(.03)
        else:raise RuntimeError('Gateway not ready')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate();cls.proc.wait(timeout=6);cls.proc.stderr.close()
        cls.backend.shutdown();cls.backend.server_close()

    def test_registry_is_not_model_verification(self):
        status,_,body=request(self.port,'GET','/api/models/capabilities')
        self.assertEqual(status,200,body)
        registry = json.loads(body)
        self.assertFalse(registry['verified'])
        self.assertNotIn('reviewed-only', [row['model'] for row in registry['data']])
        self.assertEqual([row['model'] for row in registry['reviewed_runs']], ['reviewed-only'])
        self.assertEqual(registry['reviewed_runs'][0]['ollama_manifest_sha256'], 'c'*64)

    def test_invalid_reviewed_records_fail_at_startup(self):
        for raw in ('{}', '[null]', '[{"model":"incomplete"}]'):
            with self.subTest(raw=raw):
                env = dict(os.environ, YAG_API_KEY=KEY, YAG_REVIEWED_MODEL_RUNS=raw)
                result = subprocess.run([sys.argv[1]], env=env, timeout=2, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b'YAG_REVIEWED_MODEL_RUNS', result.stderr)

    def test_denied_chat_features(self):
        p={'model':'response-echo','messages':[{'role':'user','content':'Hello'}]}
        self.assertEqual(request(self.port,'POST','/v1/chat/completions',p)[0],200)
        self.assertEqual(request(self.port,'POST','/v1/chat/completions',
            dict(p,stream=True))[0],422)
        self.assertEqual(request(self.port,'POST','/v1/chat/completions',
            dict(p,tools=[{'type':'function','function':{
                'name':'read','parameters':{'type':'object'}}}]))[0],422)
        self.assertEqual(request(self.port,'POST','/v1/chat/completions',
            dict(p,reasoning_effort='high'))[0],422)

    def test_denied_responses_and_anthropic(self):
        self.assertEqual(request(self.port,'POST','/v1/responses',{
            'model':'response-echo','input':'Hello',
            'stream':True})[0],422)
        self.assertEqual(request(self.port,'POST','/v1/responses',{
            'model':'response-echo','input':'Hello',
            'tools':[{'type':'function','name':'read',
                      'parameters':{'type':'object'}}]})[0],422)
        self.assertEqual(request(self.port,'POST','/v1/messages',{
            'model':'response-echo','max_tokens':32,
            'messages':[{'role':'user','content':'Hello'}],
            'thinking':{'type':'enabled','budget_tokens':16}})[0],422)
        self.assertEqual(request(self.port,'POST','/v1/messages',{
            'model':'response-echo','max_tokens':32,
            'messages':[{'role':'user','content':'Hello'}],
            'stream':True})[0],422)

    def test_known_supported_and_undeclared_are_forwarded(self):
        status,_,body=request(self.port,'POST','/v1/chat/completions',{
            'model':'response-tools','messages':[{'role':'user','content':'Hello'}],
            'tools':[{'type':'function','function':{
                'name':'read','parameters':{'type':'object'}}}]})
        self.assertEqual(status,200,body)
        self.assertEqual(request(self.port,'POST','/v1/chat/completions',{
            'model':'unlisted-model','messages':[{'role':'user','content':'Hello'}]})[0],200)

    def test_invalid_policy_setting_fails_before_listening(self):
        for value in ('true','yes','2'):
            env=dict(os.environ,YAG_API_KEY=KEY,YAG_ENFORCE_MODEL_CAPABILITIES=value)
            finished=subprocess.run([sys.argv[1]],env=env,timeout=2,capture_output=True)
            self.assertNotEqual(finished.returncode,0,value)
            self.assertIn(b'YAG_ENFORCE_MODEL_CAPABILITIES',finished.stderr)

if __name__=='__main__':
    unittest.main(argv=[sys.argv[0]])
