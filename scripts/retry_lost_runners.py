#!/usr/bin/env python3
"""Rerun GitHub Actions jobs that never received a runner.

GitHub occasionally has no free macOS machine. It then cancels the queued job
after about 15 minutes and marks the whole run as failed, which used to block a
release whose other packages were ready. A job that started and then failed is
a real failure and is never retried here.
"""
import argparse
import json
import subprocess
import sys
import time

ATTEMPTS = 6
POLL_SECONDS = 60
RUN_LIMIT_SECONDS = 2 * 60 * 60


def lost_runner(job):
    return (job.get('conclusion') in ('cancelled', 'failure')
            and not job.get('runner_id') and not job.get('steps'))


def should_retry(jobs):
    unsuccessful = [job for job in jobs if job.get('conclusion') not in ('success', 'skipped', 'neutral')]
    return bool(unsuccessful) and all(lost_runner(job) for job in unsuccessful)


def api(path, method='GET'):
    result = subprocess.run(['gh', 'api', '-X', method, path], check=True, capture_output=True, text=True)
    return json.loads(result.stdout) if result.stdout.strip() else {}


def supervise(repository, run_id, call=api, sleep=time.sleep):
    """Return True once the run succeeds or waits for a human reviewer."""
    base = 'repos/%s/actions/runs/%d' % (repository, run_id)
    waited = 0
    while True:
        run = call(base)
        status, attempt = run['status'], run['run_attempt']
        if status == 'waiting':
            print('The run is waiting for an environment review.')
            return True
        if status != 'completed':
            if waited >= RUN_LIMIT_SECONDS:
                print('Attempt %d is still %s; giving up.' % (attempt, status))
                return False
            sleep(POLL_SECONDS)
            waited += POLL_SECONDS
            continue
        if run['conclusion'] == 'success':
            print('Attempt %d succeeded.' % attempt)
            return True
        jobs = call(base + '/jobs?filter=latest&per_page=100')['jobs']
        if run['conclusion'] != 'failure' or not should_retry(jobs):
            print('Attempt %d ended as %s for a reason that a retry cannot fix.' % (attempt, run['conclusion']))
            return False
        if attempt >= ATTEMPTS:
            print('No runner was available in %d attempts.' % attempt)
            return False
        print('Attempt %d: no runner for %s. Retrying.' % (
            attempt, ', '.join(job['name'] for job in jobs if lost_runner(job))))
        call(base + '/rerun-failed-jobs', 'POST')
        # The API reports the finished attempt for a moment after the request.
        for _ in range(10):
            sleep(POLL_SECONDS)
            if call(base)['run_attempt'] > attempt:
                break
        else:
            print('GitHub did not start a new attempt.')
            return False
        waited = 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', required=True)
    parser.add_argument('--run-id', required=True, type=int)
    args = parser.parse_args()
    return 0 if supervise(args.repository, args.run_id) else 1


if __name__ == '__main__':
    sys.exit(main())
