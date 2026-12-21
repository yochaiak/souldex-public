"""Isolated Apple Silicon standalone evaluation of the digest-pinned runtime.

The capsule is built from the actual local signed reference app and explicitly
approved current host Python. The test harness determines the expected manifest
hash from that trusted setup and supplies it independently to every invocation.
The gateway never accepts a self-advertised manifest hash. This is a synthetic
trust fixture, not a release attestation for redistribution.
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from ministry_workflow_http import exercise as ministry
from quality_http import FIELDS, Observe, fixture, serve

PYTHON = Path('/opt/homebrew/opt/python@3.11/Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python')
LIBRARIES = (
    ('libmpdec.4.dylib', '/opt/homebrew/opt/mpdecimal/lib/libmpdec.4.dylib'),
    ('libcrypto.3.dylib', '/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib'),
    ('libssl.3.dylib', '/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib'),
    ('libsqlite3.dylib', '/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib'),
    ('liblzma.5.dylib', '/opt/homebrew/opt/xz/lib/liblzma.5.dylib'),
)
MANIFEST = 'runtime-manifest.json'


def digest_file(path):
    check(not path.is_symlink() and path.is_file(), 'only canonical regular fixture assets')
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def entry(path, label):
    return dict(path=label, bytes=path.stat().st_size, sha256=digest_file(path))


def inventory(path, label):
    check(not path.is_symlink(), 'no symbolic link in fixture inventory')
    if path.is_file():
        return [entry(path, label)]
    check(path.is_dir(), 'regular fixture directory')
    rows = []
    for child in sorted(path.iterdir()):
        rows += inventory(child, label + '/' + child.name if label else child.name)
    return rows


def host_entries():
    python = PYTHON.resolve(strict=True)
    framework = python.parents[4]
    stdlib = framework / 'lib/python3.11'
    rows = [entry(python, 'python-executable'), entry(framework / 'Python', 'python-framework'),
            entry(framework / 'Resources/Python.app/Contents/Info.plist', 'python-info')]
    for child in sorted(stdlib.iterdir()):
        if child.name not in ('site-packages', 'config-3.11-darwin'):
            rows += inventory(child, 'stdlib/' + child.name)
    for name, alias in LIBRARIES:
        rows.append(entry(Path(alias).resolve(strict=True), 'libraries/' + name))
    return sorted(rows, key=lambda value: value['path'])


def stage_signed_fixture(reference, directory):
    app = reference.parents[2]
    check(app.name == 'SOULDEX.app', 'matching signed reference app')
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--deep', str(app)], check=True)
    root = directory / 'standalone'
    root.mkdir(mode=0o700)
    scripts = 'apps/desktop/scripts/'
    data = '.private/data-1/'
    requirements = (reference / (scripts + 'data-requirements.txt')).read_text()
    versions = dict(line.split('==') for line in requirements.splitlines() if '==' in line)
    selected = [scripts + name for name in ('data-requirements.txt', 'data_worker.py', 'data_readers.py', 'data_query.py')]
    selected += [data + name for name in ('_duckdb.cpython-311-darwin.so', 'duckdb', 'duckdb-' + versions['duckdb'] + '.dist-info',
                                        'pypdf', 'pypdf-' + versions['pypdf'] + '.dist-info')]
    expected = []
    for rel in selected:
        expected.extend(inventory(reference / rel, rel))
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if (reference / rel).is_dir():
            shutil.copytree(reference / rel, target, symlinks=False)
        else:
            shutil.copy2(reference / rel, target)
    # Verify copied bytes independently against the signed source before
    # deriving the trusted test-manifest digest. No secret or user data copied.
    expected.sort(key=lambda value: value['path'])
    check(sorted(inventory(root, ''), key=lambda row: row['path']) == expected, 'signed-source payload parity')
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--deep', str(app)], check=True)
    host = host_entries()
    manifest = dict(schema='souldex-enterprise-runtime-v1', platform='macos-arm64-cpython311', files=expected, host_files=host)
    raw = json.dumps(manifest, separators=(',', ':'), sort_keys=True).encode() + b'\n'
    (root / MANIFEST).write_bytes(raw)
    (root / MANIFEST).chmod(0o600)
    trusted = hashlib.sha256(raw).hexdigest()
    return root, manifest, raw, trusted


def probe(binary, option, root, trusted=None, ready=True):
    args = [binary, option, root] + ([] if trusted is None else [trusted])
    proc = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=210, check=False)
    check(len(proc.stdout) < 512 and str(root).encode() not in proc.stdout + proc.stderr, 'bounded private diagnostic')
    report = json.loads(proc.stdout)
    check((proc.returncode == 0 and report.get('state') == 'ready') if ready else
          (proc.returncode != 0 and report.get('state') == 'unavailable'), 'runtime compatibility result ' + str(report))
    return report


def negatives(binary, root, manifest, raw, trusted):
    cases = {}

    def reject(name, supplied=trusted):
        cases[name] = probe(binary, 'verify-standalone-runtime', root, supplied, ready=False)['stage']

    reject('wrong-trusted-digest', '0' * 64)
    reject('malformed-digest', 'bad')
    (root / MANIFEST).write_bytes(raw + b'\n')
    reject('untrusted-manifest-replacement')
    (root / MANIFEST).write_bytes(raw)
    target = root / 'apps/desktop/scripts/data_worker.py'
    original = target.read_bytes()
    target.write_bytes(original + b'\n# untrusted change\n')
    reject('altered-worker')
    target.write_bytes(original)
    # Additional file, empty directory, omitted file and even a byte-identical
    # symlink must be refused. No test touches the signed reference itself.
    extra = root / 'extra-file'; extra.write_bytes(b'new')
    reject('extra-file'); extra.unlink()
    empty = root / 'empty-dir'; empty.mkdir()
    reject('extra-empty-directory'); empty.rmdir()
    target.unlink(); reject('missing-worker'); target.write_bytes(original)
    outside = root.parent / 'duplicate-worker'; outside.write_bytes(original)
    target.unlink(); target.symlink_to(outside)
    reject('symlink-worker'); target.unlink(); target.write_bytes(original)
    mode = stat.S_IMODE(target.stat().st_mode)
    target.chmod(mode | 0o022); reject('writable-worker'); target.chmod(mode)
    alias = root.parent / 'linked-root'; alias.symlink_to(root, target_is_directory=True)
    cases['symlink-root'] = probe(binary, 'verify-standalone-runtime', alias, trusted, ready=False)['stage']
    alias.unlink()

    # Deliberately pass the independently selected hash of internally invalid
    # manifests to ensure inventory enforcement also works after authentication.
    for name, altered in [('host-hash-omission', {**manifest, 'host_files': manifest['host_files'][:-1]}),
                         ('host-hash-mismatch', {**manifest, 'host_files': [{**manifest['host_files'][0], 'sha256':'0'*64}, *manifest['host_files'][1:]]}),
                         ('duplicate-payload-path', {**manifest, 'files': [*manifest['files'], manifest['files'][0]]})]:
        changed = json.dumps(altered, sort_keys=True, separators=(',', ':')).encode()
        (root / MANIFEST).write_bytes(changed)
        reject(name, hashlib.sha256(changed).hexdigest())
    (root / MANIFEST).write_bytes(raw)
    return cases


def pin_fence(binary, root, trusted, directory):
    directory.mkdir(mode=0o700)
    config, sign = issuer(directory)
    service = directory / 'service'
    tenant = 'standalone-pin-fence'
    subject = 'fixture-owner'
    target = root / 'apps/desktop/scripts/data_query.py'

    def admin(operation, **fields):
        raw = command(binary, 'admin', service, data=encoded(dict(operation=operation, **fields)))
        return json.loads(raw)

    actor = admin('account', tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)['actor']
    scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
    admin('role', scope=scope, role='member', enabled=True)
    query, expected, payload = fixture(tenant, 'synthetic-private-row', 3)
    source = query['source']
    (service / 'objects' / source['version']).write_bytes(payload)
    admin('source', tenant=tenant, workspace=WORKSPACE, source=source, valid_until=int(time.time()) + 600)
    admin('grant', scope=scope, source=source, read=True, analyze=True, export=False)
    token = sign(subject)
    observer = Observe()

    def post(port, route, values, status):
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=30)
        try:
            connection.request('POST', '/v1/jobs/' + route, encoded(values), {'Content-Type':'application/json', 'Authorization':'Bearer ' + token})
            response = connection.getresponse()
            raw = response.read(65537)
            check(response.status == status and len(raw) <= 65536, 'pin mutation response ' + str(response.status))
            check(token.encode() not in raw and str(directory).encode() not in raw, 'private result')
            return json.loads(raw)
        finally:
            connection.close()

    with serve(binary, service, config, root, observer, allow_warning=True, standalone_digest=trusted) as port:
        q = dict(query, header=True, fields=FIELDS, idempotency_key='good')
        good = post(port, 'quality-csv', q, 200)
        check(good['result'] == expected and good['state']=='completed', 'good exact quality')
        count = len(list((service / 'receipts').iterdir()))
        original = target.read_bytes()
        # Mutate a trusted pinned runtime file only in the isolated capsule.
        # Even restoring the same bytes cannot repair its file identity in
        # this process. A fresh trusted startup is required.
        target.write_bytes(original + b'\n# post-start change\n')
        try:
            for suffix in ('altered', 'restored'):
                if suffix == 'restored': target.write_bytes(original)
                request = dict(q, job_id=suffix, idempotency_key=suffix)
                failed = post(port, 'quality-csv', request, 503)
                check(failed == {'error':'service_unavailable'}, 'runtime fence response')
                check(len(list((service / 'receipts').iterdir())) == count, 'no failed receipt published')
        finally:
            if target.read_bytes() != original: target.write_bytes(original)
    return dict(verified_count=3, rejected_before_and_after_byte_restore=True, failed_receipts=0)


def run(binary, reference, temp, rust_test_binary):
    started = time.monotonic()
    root, manifest, raw, trusted = stage_signed_fixture(reference, temp)
    staging_seconds = time.monotonic() - started
    started = time.monotonic()
    old = probe(binary, 'verify-runtime', reference)
    app_probe_seconds = time.monotonic() - started
    started = time.monotonic()
    result = probe(binary, 'verify-standalone-runtime', root, trusted)
    standalone_probe_seconds = time.monotonic() - started
    check(result['quality_runtime_sha256'] != old['quality_runtime_sha256'], 'separate trust-mode fingerprints')
    no_fallback = {
        'sealed_mode_rejects_capsule':probe(binary, 'verify-runtime', root, ready=False)['stage'],
        'standalone_mode_rejects_app_without_manifest':probe(binary, 'verify-standalone-runtime', reference, trusted, ready=False)['stage'],
    }
    cases = negatives(binary, root, manifest, raw, trusted)
    check(probe(binary, 'verify-standalone-runtime', root, trusted) == result, 'fresh restored capsule verified')
    # Existing production worker sandbox's isolation, cancel and source tests
    # run with the standalone mode explicitly selected by the fixture.
    sandbox_test = False
    if rust_test_binary:
        env = dict(os.environ, SOULDEX_ENTERPRISE_DATA_RUNTIME=str(root), SOULDEX_ENTERPRISE_STANDALONE_MANIFEST_SHA256=trusted)
        subprocess.run([rust_test_binary, 'data_runner::mac::tests::actual_signed_worker_quality_and_literal_sandbox', '--ignored', '--exact'],
                       env=env, check=True, stdout=sys.stderr, timeout=90)
        sandbox_test = True
    ministry_dir = temp / 'ministry'; ministry_dir.mkdir(mode=0o700)
    started = time.monotonic()
    actual = ministry(binary, root, ministry_dir, standalone_digest=trusted)
    standalone_workflow_seconds = time.monotonic() - started
    app_dir = temp / 'app-ministry'; app_dir.mkdir(mode=0o700)
    started = time.monotonic()
    app_actual = ministry(binary, reference, app_dir)
    app_workflow_seconds = time.monotonic() - started
    check({k:v for k,v in actual.items() if k != 'observed'} == {k:v for k,v in app_actual.items() if k != 'observed'},
          'identical governed workflow evidence across trust modes')
    fence = pin_fence(binary, root, trusted, temp / 'pin-fence')
    check(probe(binary, 'verify-standalone-runtime', root, trusted) == result, 'fresh restart after exact byte restore')
    check(probe(binary, 'verify-runtime', reference) == old, 'existing sealed-app fingerprint preserved')
    return dict(standalone=result, app=old, manifest_sha256=trusted, payload_files=len(manifest['files']),
                payload_bytes=sum(row['bytes'] for row in manifest['files']), host_files=len(manifest['host_files']),
                host_bytes=sum(row['bytes'] for row in manifest['host_files']), no_fallback=no_fallback,
                rejected=cases, runtime_pin_fence=fence, actual_ministry=actual, app_ministry=app_actual,
                identical_ministry_results=True, literal_sandbox_test=sandbox_test,
                elapsed_seconds=dict(trusted_fixture_staging=staging_seconds, standalone_probe=standalone_probe_seconds,
                                     app_probe=app_probe_seconds, standalone_workflow=standalone_workflow_seconds,
                                     app_workflow=app_workflow_seconds))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', required=True, type=Path)
    parser.add_argument('--signed-reference', required=True, type=Path)
    parser.add_argument('--rust-test-binary', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='souldex-standalone-test-', dir='/private/tmp') as temp:
        print(json.dumps(run(args.binary.resolve(), args.signed_reference.resolve(), Path(temp).resolve(),
                             args.rust_test_binary.resolve() if args.rust_test_binary else None), sort_keys=True))
