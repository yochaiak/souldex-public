"""Check the build-time source snapshot over the actual local unauthenticated route."""
import argparse
import http.client
import io
import os
from pathlib import Path
import sys
import tempfile
import zipfile
sys.path.insert(0,str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, issuer, server

root = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("binary", nargs="?", type=Path, default=DEFAULT)
parser.add_argument("--expected-archive", type=Path)
args = parser.parse_args()
expected = None
if args.expected_archive is not None:
    with args.expected_archive.open("rb") as supplied:
        expected = supplied.read(8 * 1024**2 + 1)
    if len(expected) > 8 * 1024**2:
        raise ValueError("expected source offer exceeds bound")
os.umask(0o077)
with tempfile.TemporaryDirectory() as folder:
    config, _ = issuer(Path(folder))
    with server(args.binary.resolve(), Path(folder)/'pilot',config) as port:
        c = http.client.HTTPConnection('127.0.0.1',port,timeout=5)
        c.request('GET','/source')
        response = c.getresponse()
        if response.status!=200 or response.getheader('Content-Type')!='application/zip':
            raise ValueError('missing source offer')
        raw = response.read(8 * 1024**2 + 1)
        if len(raw) > 8 * 1024**2:
            raise ValueError("gateway source offer exceeds bound")
        if expected is not None and raw != expected:
            raise ValueError("gateway source offer bytes differ from the prepared archive")
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            names=(root/'releases/enterprise-files.txt').read_text().splitlines()
            # The development repository keeps the edition's own copies in this folder.
            own=root/'crates/enterprise/edition'
            if z.namelist()!=names or any(z.read(n)!=(own/n if (own/n).exists() else root/n).read_bytes() for n in names):
                raise ValueError('source offer differs from checkout')
            print('Unauthenticated loopback source offer matched',len(names),'source files.')
        c.close()
