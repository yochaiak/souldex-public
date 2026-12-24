"""Build a fixed read-only source offer. Never walk the running service's directories."""
from pathlib import Path
import stat
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
LIST = 'releases/enterprise-files.txt'
# The development repository keeps the edition's own copies here. Published source has no such folder.
EDITION = ROOT/'crates/enterprise/edition'


def inputs():
    names = (ROOT/LIST).read_text(encoding='utf-8').splitlines()
    if names != sorted(set(names)) or LIST not in names:
        raise ValueError('Expected the reviewed, sorted Enterprise manifest.')
    for name in names:
        p = Path(name)
        path = EDITION/p if (EDITION/p).exists() else ROOT/p
        if not p.parts or p.is_absolute() or '..' in p.parts or str(p)!=name or '\\' in name:
            raise ValueError('Invalid Enterprise source path')
        if any(part in {'.git','.private','node_modules','dist','target','__pycache__'} or
               part.startswith('.env') for part in p.parts):
            raise ValueError('Private or generated file in source offer')
        if path.resolve(strict=True)!=path or not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError('Invalid Enterprise input '+name)
        yield name, path


def write(destination):
    with zipfile.ZipFile(destination,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for name, path in inputs():
            info = zipfile.ZipInfo(name,(1980,1,1,0,0,0))
            info.create_system = 3
            info.external_attr = (0o100755 if name=='tools/package-enterprise' else 0o100644)<<16
            z.writestr(info,path.read_bytes(),compress_type=zipfile.ZIP_DEFLATED)


if __name__ == '__main__':
    write(sys.argv[1])
