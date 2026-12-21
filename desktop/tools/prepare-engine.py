#!/usr/bin/env python3
"""Check the local SOUL Engine dependency. Rebuild a missing copy only from a matching source."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile

ROOT=Path(__file__).resolve().parents[1]
VENDOR=ROOT/'vendor/soul-runtime'
PIN=json.loads((ROOT/'releases/engine.lock').read_text())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check(tree):
    for name,want in PIN['members'].items():
        p=tree/name
        if not p.is_file() or p.resolve()!=p or digest(p.read_bytes())!=want:
            raise ValueError('Engine drift in '+name)
    members={str(p.relative_to(tree)) for p in tree.rglob('*') if p.is_file() or p.is_symlink()}
    if members!=PIN['members'].keys():
        raise ValueError('Unexpected files in the pinned dependency')
    if digest(json.dumps(PIN['members'],sort_keys=True,separators=(',',':')).encode())!=PIN['sha256']:
        raise ValueError('Engine member index mismatch')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--from-engine',type=Path)
    args=parser.parse_args()
    if args.from_engine:
        external=args.from_engine.resolve(strict=True)
        with tempfile.TemporaryDirectory(dir=VENDOR.parent) as folder:
            tree=Path(folder)
            for name in PIN['members']:
                origin=external/'LICENSE' if name=='LICENSE' else external/'core'/name
                if origin.resolve()!=origin:
                    raise ValueError('Unexpected input link')
                target=tree/name
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(origin.read_bytes())
            check(tree)
            if not VENDOR.exists():
                tree.rename(VENDOR)
    check(VENDOR)
    print('Pinned SOUL Engine',PIN['version'],PIN['sha256'])
