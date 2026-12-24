#!/usr/bin/env python3
"""Look up a reviewed Colibri report for an exact gateway and model revision."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import sys

from release_gate import PROTOCOLS, SHA40, SHA64, evaluate


def lookup(directory, model, manifest, commit, *, now=None):
    if not SHA40.fullmatch(commit) or not SHA64.fullmatch(manifest) or not model:
        raise ValueError('Expected model ID, full gateway SHA and model manifest SHA-256')
    model_hash = hashlib.sha256(model.encode('utf-8')).hexdigest()
    filename = f'{commit.lower()}-{model_hash}-{manifest.lower()}.json'
    report = evaluate(directory / filename, commit, now=now, require_model_digest=True)
    if report['model_id_sha256'] != model_hash or report['ollama_manifest_sha256'].lower() != manifest.lower():
        raise ValueError('Report belongs to another model or revision')
    return {
        'source': 'real_upstream_gateway_probe',
        'model_id_sha256': model_hash,
        'gateway_commit': report['commit'],
        'ollama_manifest_sha256': manifest.lower(),
        'measured_at_utc': report['measured_at_utc'],
        'protocols': sorted(PROTOCOLS),
        'features': ['streaming', 'function_tools'],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True, type=Path)
    parser.add_argument('--model', required=True)
    parser.add_argument('--manifest', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--host-record', action='store_true',
                        help='Export a compact record for YAG_REVIEWED_MODEL_RUNS')
    args = parser.parse_args()
    try:
        record = lookup(args.directory, args.model, args.manifest, args.commit)
    except (ValueError, OSError) as exc:
        print(f'Capability lookup failed: {exc}', file=sys.stderr)
        return 1
    if args.host_record:
        if len(args.model.encode('utf-8')) > 255 or any(ord(c) < 32 or ord(c) == 127 for c in args.model):
            print('Model ID cannot be represented in Host configuration', file=sys.stderr)
            return 1
        stamp = datetime.datetime.fromisoformat(record['measured_at_utc'])
        record = {'model': args.model, 'gateway_commit': record['gateway_commit'],
                  'ollama_manifest_sha256': record['ollama_manifest_sha256'],
                  'measured_at_unix': int(stamp.timestamp())}
    print(json.dumps(record, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
