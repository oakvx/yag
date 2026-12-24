#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    'retry', Path(__file__).resolve().parents[1] / 'scripts/retry_lost_runners.py')
retry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retry)

# Shapes copied from the failed weekly release of 2026-12-21.
OK = {'name': 'Host', 'conclusion': 'success', 'runner_id': 7, 'steps': [{}]}
LOST = {'name': 'Desktop macos', 'conclusion': 'cancelled', 'runner_id': 0, 'steps': []}
SKIPPED = {'name': 'Publish', 'conclusion': 'skipped', 'runner_id': None, 'steps': []}
BROKEN = {'name': 'Desktop windows', 'conclusion': 'failure', 'runner_id': 9, 'steps': [{}]}


class Actions:
    """A run whose successive attempts end with the given job lists."""
    def __init__(self, *attempts, final='failure'):
        self.attempts, self.final, self.current, self.reruns = attempts, final, 1, 0

    def __call__(self, path, method='GET'):
        if method == 'POST':
            assert path.endswith('/rerun-failed-jobs')
            self.reruns += 1
            self.current += 1
            return {}
        jobs = self.attempts[min(self.current, len(self.attempts)) - 1]
        if '/jobs' in path:
            return {'jobs': jobs}
        bad = any(job['conclusion'] not in ('success', 'skipped') for job in jobs)
        return {'status': 'completed', 'run_attempt': self.current, 'conclusion': self.final if bad else 'success'}


class RetryTest(unittest.TestCase):
    def run_with(self, actions):
        return retry.supervise('o/r', 1, call=actions, sleep=lambda _: None)

    def test_lost_runner_is_retried_until_it_builds(self):
        actions = Actions([OK, LOST, SKIPPED], [OK, LOST, SKIPPED], [OK, OK, OK])
        self.assertTrue(self.run_with(actions))
        self.assertEqual(actions.reruns, 2)

    def test_real_failures_are_never_hidden(self):
        for jobs in ([OK, BROKEN], [BROKEN, LOST]):
            actions = Actions(jobs)
            self.assertFalse(self.run_with(actions))
            self.assertEqual(actions.reruns, 0)

    def test_cancelled_run_stays_cancelled(self):
        actions = Actions([OK, LOST], final='cancelled')
        self.assertFalse(self.run_with(actions))
        self.assertEqual(actions.reruns, 0)

    def test_attempts_are_bounded(self):
        actions = Actions([OK, LOST])
        self.assertFalse(self.run_with(actions))
        self.assertEqual(actions.current, retry.ATTEMPTS)


if __name__ == '__main__':
    unittest.main()
